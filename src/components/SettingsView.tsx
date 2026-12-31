import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { FolderOpen, Shield, FileBox, Download, Zap, RefreshCcw, Library } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';
import { Panel, FormLabel } from './ui/Layout';
import { Button } from './ui/Button';
import { CustomSelect } from './ui/CustomSelect';
import { Input } from './ui/Input';
import { PathPicker } from './ui/PathPicker';
import { Toggle } from './ui/Toggle';
import { open } from '@tauri-apps/plugin-shell';
import { AUDIO_BITRATE_OPTIONS, VIDEO_CODEC_OPTIONS, VIDEO_QUALITY_OPTIONS, type AudioBitrate, type VideoCodec, type VideoQuality } from '../config/mediaSettings';
import type { AutoEmbedBpmGridMode } from '../services/beatgrid';
import { checkForAppUpdate, installAppUpdate, type AppUpdateInfo } from '../services/updater';
import { YtDlpService } from '../services/ytdlp';
import { InlineNotice } from './ui/InlineNotice';
import { showToast } from './ui/Toast';

export default function SettingsView() {
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const [isUpdatingYtDlp, setIsUpdatingYtDlp] = useState(false);
  const [updateNotice, setUpdateNotice] = useState('');
  const [isCheckingAppUpdate, setIsCheckingAppUpdate] = useState(false);
  const [isInstallingAppUpdate, setIsInstallingAppUpdate] = useState(false);
  const [installProgressPct, setInstallProgressPct] = useState<number | null>(null);
  const availableUpdate = useAppStore((s) => s.availableUpdate);
  const setAvailableUpdate = useAppStore((s) => s.setAvailableUpdate);
  const [localCheckResult, setLocalCheckResult] = useState<AppUpdateInfo | null>(null);
  const appUpdateInfo = localCheckResult ?? availableUpdate;
  const [appUpdateError, setAppUpdateError] = useState('');
  const [concurrentDraft, setConcurrentDraft] = useState(String(settings.maxConcurrentDownloads));

  return (
    <div className="flex flex-col w-full h-full min-h-0 overflow-hidden">
      <Panel className="flex-1 flex flex-col min-w-0 min-h-0 h-full overflow-hidden" noPadding>
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-4 flex flex-col gap-5">
          {/* 1. GENERAL & OUTPUT */}
          <div className="bg-appbg border border-subtleborder rounded-2xl p-4 space-y-4">
            <h3 className="flex items-center gap-2 font-zen font-black text-ink text-sm border-b border-subtleborder pb-2">
              <FolderOpen className="w-4 h-4 text-toska" /> General defaults & output
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <FormLabel text="Default output folder" icon={FolderOpen} />
                <PathPicker
                  value={settings.defaultOutputDir}
                  onChange={(path) => updateSettings({ defaultOutputDir: path })}
                  placeholder="Not set..."
                  directory={true}
                />
              </div>

              <div className="flex items-center pt-6">
                <Toggle
                  checked={settings.closeToTray}
                  onChange={(checked) => updateSettings({ closeToTray: checked })}
                  label="Minimize to system tray on close"
                  description="Keep running in background when closed."
                  variant="checkbox"
                />
              </div>
            </div>

            <div className="pt-3 border-t border-subtleborder">
              <Toggle
                checked={settings.debugMode}
                onChange={(checked) => updateSettings({ debugMode: checked })}
                label="Enable debug console logging"
                description="Logs API queries, FFmpeg arguments, encoder choices, and preview diagnostics to System Logs (>_)."
                variant="checkbox"
              />
            </div>
          </div>

          {/* 2. MEDIA PRESETS */}
          <div className="bg-appbg border border-subtleborder rounded-2xl p-4 space-y-4">
            <h3 className="flex items-center gap-2 font-zen font-black text-ink text-sm border-b border-subtleborder pb-2">
              <FileBox className="w-4 h-4 text-toska" /> Media quality presets
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <FormLabel text="Default video resolution" />
                <CustomSelect
                  options={[...VIDEO_QUALITY_OPTIONS]}
                  value={settings.defaultVideoQuality}
                  onChange={(val) => updateSettings({ defaultVideoQuality: val as VideoQuality })}
                  className="w-full shrink-0"
                />
              </div>

              <div>
                <FormLabel text="Default video codec" />
                <CustomSelect
                  options={[...VIDEO_CODEC_OPTIONS]}
                  value={settings.defaultVideoCodec}
                  onChange={(val) => updateSettings({ defaultVideoCodec: val as VideoCodec })}
                  className="w-full shrink-0"
                />
              </div>

              <div>
                <FormLabel text="Default audio bitrate (MP3)" />
                <CustomSelect
                  options={[...AUDIO_BITRATE_OPTIONS]}
                  value={settings.defaultAudioBitrate}
                  onChange={(val) => updateSettings({ defaultAudioBitrate: val as AudioBitrate })}
                  className="w-full shrink-0"
                />
              </div>

              <div>
                <FormLabel text="Auto-embed BPM & Beat Grid (MP3)" />
                <CustomSelect
                  options={[
                    { value: 'songs-only', label: 'Songs Only (Smart)' },
                    { value: 'all', label: 'Always Analyze All MP3s' },
                    { value: 'off', label: 'Off' },
                  ]}
                  value={settings.autoEmbedBpmGrid}
                  onChange={(val) => updateSettings({ autoEmbedBpmGrid: val as AutoEmbedBpmGridMode })}
                  className="w-full shrink-0"
                />
              </div>
            </div>

            <div className="pt-3 border-t border-subtleborder flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <Toggle
                checked={settings.autoSyncDjBridgeFiles}
                onChange={(checked) => updateSettings({ autoSyncDjBridgeFiles: checked })}
                label="Auto-sync DJ Bridge Files on Cue Save"
                description="Incrementally updates eltoolkit-rekordbox.xml and eltoolkit-traktor.nml in your output folder without touching live DJ databases."
                variant="checkbox"
              />
              {settings.defaultOutputDir && (
                <div className="flex items-center gap-1.5 shrink-0">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const sep = settings.defaultOutputDir.includes('\\') ? '\\' : '/';
                      const p = `${settings.defaultOutputDir}${sep}eltoolkit-rekordbox.xml`;
                      void navigator.clipboard.writeText(p).then(() => {
                        showToast('Copied Rekordbox XML path.', 'success');
                      });
                    }}
                  >
                    Copy XML Path
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      const sep = settings.defaultOutputDir.includes('\\') ? '\\' : '/';
                      const p = `${settings.defaultOutputDir}${sep}eltoolkit-traktor.nml`;
                      void navigator.clipboard.writeText(p).then(() => {
                        showToast('Copied Traktor NML path.', 'success');
                      });
                    }}
                  >
                    Copy NML Path
                  </Button>
                </div>
              )}
            </div>
          </div>

          {/* 3. DOWNLOAD & NETWORK BEHAVIOR */}
          <div className="bg-appbg border border-subtleborder rounded-2xl p-4 space-y-4">
            <h3 className="flex items-center gap-2 font-zen font-black text-ink text-sm border-b border-subtleborder pb-2">
              <Download className="w-4 h-4 text-toska" /> Download & network behavior
            </h3>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <Toggle
                  checked={settings.enableConcurrentDownloads}
                  onChange={(checked) => updateSettings({ enableConcurrentDownloads: checked })}
                  label="Enable parallel downloads"
                  description="Download multiple links or batch items concurrently."
                  variant="checkbox"
                />
              </div>

              <div>
                <label className="block text-[11px] font-mono font-bold text-muted mb-1">Max concurrent downloads</label>
                <Input
                  type="number"
                  min="1"
                  max="10"
                  value={concurrentDraft}
                  onChange={(e) => setConcurrentDraft(e.target.value)}
                  onBlur={() => {
                    const parsed = Math.min(10, Math.max(1, parseInt(concurrentDraft, 10) || 1));
                    setConcurrentDraft(String(parsed));
                    updateSettings({ maxConcurrentDownloads: parsed });
                  }}
                  disabled={!settings.enableConcurrentDownloads}
                  className="font-bold text-xs bg-panel disabled:opacity-50"
                />
                <p className="mt-1 text-[10px] font-mono text-muted">Keep between 2-3 to avoid rate limits from strict hosts.</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-subtleborder">
              <div>
                <FormLabel text="Speed limit throttle" icon={Zap} iconColor="text-oshipink" />
                <Input
                  type="text"
                  value={settings.rateLimitSpeed}
                  onChange={(e) => updateSettings({ rateLimitSpeed: e.target.value })}
                  placeholder="e.g. 5M (Leave empty for max)"
                  className="bg-panel text-xs"
                />
                <p className="mt-1 text-[10px] font-mono text-muted">Optional download speed throttle (e.g. 5M = 5 MB/s, 500K = 500 KB/s).</p>
              </div>

              <div>
                <FormLabel text="Engine binary updates" icon={RefreshCcw} iconColor="text-toska" />
                <div className="flex flex-col gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={isUpdatingYtDlp}
                    onClick={async () => {
                      setIsUpdatingYtDlp(true);
                      setUpdateNotice('');
                      try {
                        await YtDlpService.updateYtDlp(setUpdateNotice);
                        showToast('yt-dlp updated successfully.', 'success');
                      } catch (error) {
                        const detail = String(error);
                        setUpdateNotice(detail);
                        showToast('yt-dlp update failed.', 'error', detail);
                      } finally {
                        setIsUpdatingYtDlp(false);
                      }
                    }}
                    className="h-10 text-xs self-start"
                    size="md"
                    icon={RefreshCcw}
                  >
                    {isUpdatingYtDlp ? 'Updating engine...' : 'Check for yt-dlp update'}
                  </Button>
                  {updateNotice && <InlineNotice message={updateNotice} tone={updateNotice.startsWith('Update failed') ? 'error' : 'success'} />}
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-subtleborder flex flex-col gap-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <Toggle
                  checked={settings.checkAppUpdatesOnStartup}
                  onChange={(checked) => updateSettings({ checkAppUpdatesOnStartup: checked })}
                  label="Check for app updates on startup"
                  description="Checks GitHub Releases for new ElToolkitDeRWBU versions when the app opens."
                  variant="checkbox"
                />
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  icon={RefreshCcw}
                  disabled={isCheckingAppUpdate || isInstallingAppUpdate}
                  onClick={async () => {
                    setIsCheckingAppUpdate(true);
                    setAppUpdateError('');
                    try {
                      const info = await checkForAppUpdate();
                      setLocalCheckResult(info);
                      setAvailableUpdate(info.hasUpdate ? info : null);
                      if (!info.hasUpdate) {
                        showToast(`You're on the latest version (v${info.currentVersion}).`, 'success');
                      }
                    } catch (err) {
                      const detail = String(err);
                      setAppUpdateError(detail);
                      showToast('Could not check for app updates.', 'error', detail);
                    } finally {
                      setIsCheckingAppUpdate(false);
                    }
                  }}
                  className="h-10 text-xs shrink-0"
                >
                  {isCheckingAppUpdate ? 'Checking...' : 'Check for App Updates'}
                </Button>
              </div>

              {appUpdateError && <InlineNotice message={appUpdateError} tone="error" />}
              {appUpdateInfo && appUpdateInfo.hasUpdate && (
                <div className="rounded-xl border border-toska/40 bg-panel p-3 flex flex-col gap-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-zen font-black text-ink">
                        Update available: v{appUpdateInfo.latestVersion} (current: v{appUpdateInfo.currentVersion})
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {appUpdateInfo.canInAppInstall && appUpdateInfo.updaterHandle ? (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={isInstallingAppUpdate}
                          onClick={async () => {
                            if (!appUpdateInfo.updaterHandle) return;
                            setIsInstallingAppUpdate(true);
                            setInstallProgressPct(0);
                            try {
                              await installAppUpdate(appUpdateInfo.updaterHandle, (downloaded, total) => {
                                if (total && total > 0) {
                                  setInstallProgressPct(Math.min(100, Math.round((downloaded / total) * 100)));
                                }
                              });
                            } catch (err) {
                              const detail = String(err);
                              setAppUpdateError(detail);
                              showToast('App update installation failed.', 'error', detail);
                              setIsInstallingAppUpdate(false);
                            }
                          }}
                        >
                          {isInstallingAppUpdate
                            ? `Installing${installProgressPct !== null ? ` (${installProgressPct}%)` : '...'}`
                            : 'Install & Restart'}
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          onClick={() => {
                            void open(appUpdateInfo.releaseUrl);
                          }}
                        >
                          Download Update
                        </Button>
                      )}
                    </div>
                  </div>
                  {appUpdateInfo.notes && (
                    <div className="max-h-36 overflow-y-auto rounded-lg border border-subtleborder bg-appbg/60 p-2.5 text-[11px] font-mono text-muted whitespace-pre-wrap leading-relaxed">
                      {appUpdateInfo.notes}
                    </div>
                  )}
                </div>
              )}
              {appUpdateInfo && !appUpdateInfo.hasUpdate && (
                <InlineNotice message={`Up to date (v${appUpdateInfo.currentVersion}).`} tone="success" />
              )}
            </div>
          </div>

          {/* 4. KHINSIDER BROWSER */}
          <div className="bg-appbg border border-subtleborder rounded-2xl p-4 space-y-4">
            <h3 className="flex items-center gap-2 font-zen font-black text-ink text-sm border-b border-subtleborder pb-2">
              <Library className="w-4 h-4 text-toska" /> Enable Other Menus
            </h3>
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
              <Toggle
                checked={settings.enableKhinsider}
                onChange={(checked) => updateSettings({ enableKhinsider: checked })}
                label="Enable Game Music navigation"
                description="Shows the Game Music tab on the navigation rail."
                variant="checkbox"
              />
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={() => {
                  void invoke('clear_khinsider_cache')
                    .then(() => showToast('Khinsider cache cleared.', 'success'))
                    .catch((error) => showToast('Could not clear Khinsider cache.', 'error', String(error)));
                }}
                className="shrink-0"
              >
                Clear music cache
              </Button>
            </div>
            <div className="pt-3 border-t border-subtleborder">
              <Toggle
                checked={settings.enableAnimeThemes}
                onChange={(checked) => updateSettings({ enableAnimeThemes: checked })}
                label="Enable Anime Song Database"
                description="Shows the Anime Song Database tab (AnimeThemes + AniList + BPM/Key) on the navigation rail."
                variant="checkbox"
              />
            </div>
          </div>

          {/* 5. AUTHENTICATION & COOKIES */}
          <div className="bg-appbg border border-subtleborder rounded-2xl p-4 space-y-4">
            <div className="border-b border-subtleborder pb-2">
              <h3 className="flex items-center gap-2 font-zen font-black text-ink text-sm">
                <Shield className="w-4 h-4 text-oshipink" /> Authentication & cookies
              </h3>
            </div>
            <p className="text-xs font-mono text-muted leading-relaxed">
              Use cookies from an installed browser or export a Netscape format <code className="text-ink font-bold">cookies.txt</code> to download private or restricted streams.
            </p>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <FormLabel text="Browser session cookies" />
                <select
                  value={settings.browserForCookies}
                  onChange={(e) => updateSettings({ browserForCookies: e.target.value, cookiesFilePath: '' })}
                  className="game-select font-bold text-xs bg-panel"
                >
                  <option value="">None (Public mode)</option>
                  <option value="chrome">Google Chrome</option>
                  <option value="firefox">Mozilla Firefox</option>
                  <option value="edge">Microsoft Edge</option>
                  <option value="brave">Brave Browser</option>
                  <option value="safari">Apple Safari</option>
                  <option value="opera">Opera</option>
                </select>
                <p className="mt-1 text-[10px] font-mono text-muted">Automatically reads session cookies from installed browser profile.</p>
              </div>

              <div>
                <FormLabel text="Or Netscape cookies.txt file" />
                <PathPicker
                  value={settings.cookiesFilePath}
                  onChange={(path) => updateSettings({ cookiesFilePath: path })}
                  placeholder="No cookies file selected..."
                  directory={false}
                  filters={[{ name: 'Text Files', extensions: ['txt'] }]}
                />
                <div className="flex items-center justify-between mt-1">
                  <p className="text-[10px] font-mono text-muted">Standard cookies.txt exported file</p>
                  {settings.cookiesFilePath && (
                    <button
                      type="button"
                      onClick={() => {
                        updateSettings({ cookiesFilePath: '' });
                        showToast('Cookies file path cleared.', 'info');
                      }}
                      className="text-[10px] font-mono font-bold text-oshipink underline hover:opacity-80"
                    >
                      Clear cookies file
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}
