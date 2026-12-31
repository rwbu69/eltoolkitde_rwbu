use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::Instant;

pub struct CachedKhinsiderHtml {
    pub fetched_at: Instant,
    pub html: String,
}

pub struct AppState {
    pub close_to_tray: Mutex<bool>,
    pub http_client: reqwest::Client,
    pub canceled_khinsider_downloads: Mutex<HashSet<String>>,
    pub khinsider_html_cache: Mutex<HashMap<String, CachedKhinsiderHtml>>,
    pub khinsider_enabled: Mutex<bool>,
    pub animethemes_enabled: Mutex<bool>,
    pub animethemes_cover_cache: Mutex<HashMap<String, crate::commands::animethemes::AnimeShowMeta>>,
    pub animethemes_analysis_cache: Mutex<HashMap<String, crate::commands::audio::AudioAnalysisDto>>,
}

impl Default for AppState {
    fn default() -> Self {
        let http_client = reqwest::Client::builder()
            .pool_max_idle_per_host(8)
            .user_agent(concat!(
                "ElToolkitDeRWBU/",
                env!("CARGO_PKG_VERSION"),
                " (+https://github.com/rwbu69/eltoolkitde_rwbu)"
            ))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());

        Self {
            close_to_tray: Mutex::new(true),
            http_client,
            canceled_khinsider_downloads: Mutex::new(HashSet::new()),
            khinsider_html_cache: Mutex::new(HashMap::new()),
            khinsider_enabled: Mutex::new(false),
            animethemes_enabled: Mutex::new(false),
            animethemes_cover_cache: Mutex::new(HashMap::new()),
            animethemes_analysis_cache: Mutex::new(HashMap::new()),
        }
    }
}
