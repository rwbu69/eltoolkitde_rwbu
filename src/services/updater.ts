import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

export interface AppUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  canInAppInstall: boolean;
  releaseUrl: string;
  notes: string;
  publishedAt?: string | null;
  updaterHandle?: Update;
}

interface FallbackReleaseDto {
  current_version: string;
  latest_version: string;
  has_update: boolean;
  release_url: string;
  notes: string;
  published_at?: string | null;
}

export async function checkForAppUpdate(): Promise<AppUpdateInfo> {
  const currentVersion = await getVersion().catch(() => '0.1.4');
  const isMacOs = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);

  // Try official Tauri v2 updater first (signed latest.json), except unsigned macOS where DMG release page is safer
  if (!isMacOs) {
    try {
      const update = await check();
      if (update) {
        return {
          currentVersion: update.currentVersion || currentVersion,
          latestVersion: update.version,
          hasUpdate: true,
          canInAppInstall: true,
          releaseUrl: `https://github.com/rwbu69/eltoolkitde_rwbu/releases/tag/app-v${update.version}`,
          notes: update.body ?? '',
          publishedAt: update.date ?? null,
          updaterHandle: update,
        };
      }
      return {
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        canInAppInstall: true,
        releaseUrl: 'https://github.com/rwbu69/eltoolkitde_rwbu/releases/latest',
        notes: '',
      };
    } catch {
      // Fallback to GitHub Releases API if latest.json or pubkey is not configured yet
    }
  }

  const fallback = await invoke<FallbackReleaseDto>('check_app_release_fallback');
  return {
    currentVersion: fallback.current_version || currentVersion,
    latestVersion: fallback.latest_version,
    hasUpdate: fallback.has_update,
    canInAppInstall: false,
    releaseUrl: fallback.release_url,
    notes: fallback.notes,
    publishedAt: fallback.published_at,
  };
}

export async function installAppUpdate(
  update: Update,
  onProgress?: (downloadedBytes: number, totalBytes?: number) => void,
): Promise<void> {
  let downloaded = 0;
  let total: number | undefined;
  await update.downloadAndInstall((event) => {
    if (event.event === 'Started') {
      total = event.data.contentLength;
      onProgress?.(0, total);
    } else if (event.event === 'Progress') {
      downloaded += event.data.chunkLength;
      onProgress?.(downloaded, total);
    } else if (event.event === 'Finished') {
      onProgress?.(total ?? downloaded, total);
    }
  });
  await relaunch();
}
