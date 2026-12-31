use serde::{Deserialize, Serialize};
use std::fs;
use std::process::Command as ProcessCommand;
use tauri::Manager;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct AppReleaseCheckDto {
    pub current_version: String,
    pub latest_version: String,
    pub has_update: bool,
    pub release_url: String,
    pub notes: String,
    pub published_at: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubLatestRelease {
    tag_name: String,
    html_url: String,
    body: Option<String>,
    published_at: Option<String>,
}

pub fn parse_semver_tuple(raw: &str) -> Option<(u64, u64, u64)> {
    let cleaned = raw
        .trim()
        .trim_start_matches("app-v")
        .trim_start_matches('v');
    let core = cleaned.split('-').next().unwrap_or(cleaned);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

#[tauri::command]
pub async fn check_app_release_fallback(
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<AppReleaseCheckDto, String> {
    let current_version = env!("CARGO_PKG_VERSION").to_string();
    let resp = state
        .http_client
        .get("https://api.github.com/repos/rwbu69/eltoolkitde_rwbu/releases/latest")
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Failed to check GitHub releases: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub releases returned HTTP {}", resp.status()));
    }

    let body = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read GitHub release response: {e}"))?;
    let release: GitHubLatestRelease = serde_json::from_str(&body)
        .map_err(|e| format!("Failed to parse GitHub release JSON: {e}"))?;

    let latest_clean = release
        .tag_name
        .trim()
        .trim_start_matches("app-v")
        .trim_start_matches('v')
        .to_string();

    let has_update = match (
        parse_semver_tuple(&latest_clean),
        parse_semver_tuple(&current_version),
    ) {
        (Some(latest), Some(current)) => latest > current,
        _ => latest_clean != current_version,
    };

    Ok(AppReleaseCheckDto {
        current_version,
        latest_version: latest_clean,
        has_update,
        release_url: release.html_url,
        notes: release.body.unwrap_or_default(),
        published_at: release.published_at,
    })
}

#[cfg(test)]
mod tests {
    use super::parse_semver_tuple;

    #[test]
    fn parses_app_v_and_plain_semver_tags() {
        assert_eq!(parse_semver_tuple("app-v0.1.5"), Some((0, 1, 5)));
        assert_eq!(parse_semver_tuple("v0.1.4"), Some((0, 1, 4)));
        assert!(parse_semver_tuple("app-v0.1.5") > parse_semver_tuple("0.1.4"));
    }
}

#[tauri::command]
pub async fn update_ytdlp(app: tauri::AppHandle) -> Result<String, String> {
    tokio::task::spawn_blocking(move || update_ytdlp_blocking(app))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

fn update_ytdlp_blocking(app: tauri::AppHandle) -> Result<String, String> {
    let mut search_dirs = vec![];
    if let Ok(resource_dir) = app.path().resource_dir() {
        search_dirs.push(resource_dir);
    }
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(parent) = exe_path.parent() {
            search_dirs.push(parent.to_path_buf());
        }
    }

    let binary_name = if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };
    let binary_path = search_dirs
        .into_iter()
        .map(|dir| dir.join(binary_name))
        .find(|path| path.is_file())
        .ok_or_else(|| format!("Could not find {binary_name}."))?;
    let temp_path = binary_path.with_extension(if cfg!(windows) {
        "exe.download"
    } else {
        "download"
    });
    let backup_path = binary_path.with_extension(if cfg!(windows) {
        "exe.backup"
    } else {
        "backup"
    });
    let url = if cfg!(windows) {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
    } else if cfg!(target_os = "macos") {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos"
    } else {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
    };

    let _ = fs::remove_file(&temp_path);
    let download = ProcessCommand::new(if cfg!(windows) { "curl.exe" } else { "curl" })
        .args(["--fail", "--location", "--retry", "3", "--output"])
        .arg(&temp_path)
        .arg(url)
        .status()
        .map_err(|e| format!("Failed to start downloader: {e}"))?;
    if !download.success() {
        let _ = fs::remove_file(&temp_path);
        return Err(format!("yt-dlp download failed with status {download}"));
    }

    let version = ProcessCommand::new(&temp_path)
        .arg("--version")
        .output()
        .map_err(|e| format!("Downloaded yt-dlp could not be started: {e}"))?;
    if !version.status.success() {
        let _ = fs::remove_file(&temp_path);
        return Err("Downloaded yt-dlp failed executable validation.".to_string());
    }

    let _ = fs::remove_file(&backup_path);
    fs::rename(&binary_path, &backup_path).map_err(|e| format!("Could not back up yt-dlp: {e}"))?;
    if let Err(error) = fs::rename(&temp_path, &binary_path) {
        let _ = fs::rename(&backup_path, &binary_path);
        return Err(format!("Could not install updated yt-dlp: {error}"));
    }
    let _ = fs::remove_file(&backup_path);
    Ok(String::from_utf8_lossy(&version.stdout).trim().to_string())
}
