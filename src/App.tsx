import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-shell';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Download, Sliders, Edit3, Settings, Moon, Sun, CheckCircle2, Library, Terminal, Tv, ArrowUpCircle, Disc3, X } from 'lucide-react';
import DownloaderView from './components/DownloaderView';
import RenameView from './components/RenameView';
import SettingsView from './components/SettingsView';
import TerminalLogView from './components/TerminalLogView';
import { Button } from './components/ui/Button';
import { Titlebar } from './components/ui/Titlebar';
import { Tooltip } from './components/ui/Tooltip';
import { useAppStore } from './store/useAppStore';
import { showToast, ToastHost } from './components/ui/Toast';
import { setDebugLoggingEnabled } from './utils/toolkitEvents';
import { checkForAppUpdate, installAppUpdate } from './services/updater';
import appIcon from './assets/icon.png';

const KhinsiderView = lazy(() => import('./components/KhinsiderView'));
const AnimeThemesView = lazy(() => import('./components/AnimeThemesView'));
const AudioStudioView = lazy(() => import('./components/AudioStudioView'));
const CueView = lazy(() => import('./components/CueView'));

export type MainTab = 'downloader' | 'khinsider' | 'animethemes' | 'cue' | 'studio' | 'rename' | 'settings';

function App() {
  const [activeTab, setActiveTab] = useState<MainTab>('downloader');
  const hasCheckedUpdatesRef = useRef(false);
  const [showUpdateModal, setShowUpdateModal] = useState(false);
  const [isInstallingUpdate, setIsInstallingUpdate] = useState(false);
  const [updateProgressPct, setUpdateProgressPct] = useState<number | null>(null);
  const [updateInstallError, setUpdateInstallError] = useState('');
  const settings = useAppStore((s) => s.settings);
  const updateSettings = useAppStore((s) => s.updateSettings);
  const sessionCueCount = useAppStore((s) => s.sessionCueTracks.length);
  const availableUpdate = useAppStore((s) => s.availableUpdate);
  const setAvailableUpdate = useAppStore((s) => s.setAvailableUpdate);

  useEffect(() => {
    if (settings.theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [settings.theme]);

  useEffect(() => {
    invoke('set_khinsider_enabled', { enabled: settings.enableKhinsider }).catch(console.error);
  }, [settings.enableKhinsider]);

  useEffect(() => {
    invoke('set_animethemes_enabled', { enabled: settings.enableAnimeThemes }).catch(console.error);
  }, [settings.enableAnimeThemes]);

  useEffect(() => {
    setDebugLoggingEnabled(settings.debugMode);
  }, [settings.debugMode]);

  useEffect(() => {
    if (!settings.checkAppUpdatesOnStartup || hasCheckedUpdatesRef.current) return;
    hasCheckedUpdatesRef.current = true;
    void checkForAppUpdate()
      .then((info) => {
        if (!info.hasUpdate) return;
        setAvailableUpdate(info);
        setShowUpdateModal(true);
        showToast(`Update v${info.latestVersion} is available!`, 'info');
      })
      .catch(() => {
        // Silent fail on startup update check (offline / rate-limited)
      });
  }, [settings.checkAppUpdatesOnStartup, setAvailableUpdate]);

  useEffect(() => {
    if (!showUpdateModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isInstallingUpdate) {
        setShowUpdateModal(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showUpdateModal, isInstallingUpdate]);

  useEffect(() => {
    if (!settings.enableKhinsider && activeTab === 'khinsider') {
      setActiveTab('downloader');
    }
    if (!settings.enableAnimeThemes && activeTab === 'animethemes') {
      setActiveTab('downloader');
    }
  }, [settings.enableKhinsider, settings.enableAnimeThemes, activeTab]);

  useEffect(() => {
    const timer = setTimeout(() => {
      invoke('close_splashscreen').catch(console.error);
    }, 1000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    let unlisten: () => void;
    getCurrentWindow().onDragDropEvent((event) => {
      if (event.payload.type === 'drop') {
        window.dispatchEvent(new CustomEvent('toolkit-drop', { detail: event.payload.paths }));
      }
    }).then(u => unlisten = u);
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const [hasTerminalError, setHasTerminalError] = useState(false);
  useEffect(() => {
    const handleLog = (e: Event) => {
      const customEvent = e as CustomEvent<string>;
      if (customEvent.detail && (customEvent.detail.includes('ERROR') || customEvent.detail.includes('error'))) {
        setHasTerminalError(true);
      }
    };
    window.addEventListener('toolkit-log', handleLog);
    return () => window.removeEventListener('toolkit-log', handleLog);
  }, []);

  return (
    <div className="flex flex-col w-screen h-screen overflow-hidden bg-appbg">
      <Titlebar />
      <ToastHost />

      {/* BODY CONTAINER (Rail + Stage) */}
      <div className="flex flex-1 w-full h-full min-h-0 overflow-hidden">
        {/* DESKTOP ARCADE RAIL (Left, >= 1024px) */}
        <aside className="hidden lg:flex flex-col items-center justify-between w-20 py-5 bg-panel border-r-2 border-subtleborder shadow-game-thick z-30 shrink-0">
          {/* Top: App Avatar */}
          <div className="flex flex-col items-center gap-6">
            <div className="w-12 h-12 rounded-2xl border-3 border-gameborder bg-panel shadow-game-thin overflow-hidden p-1 flex items-center justify-center shrink-0">
              <img src={appIcon} alt="ElToolkit" className="w-full h-full object-contain rounded-xl" />
            </div>

            {/* Navigation Icons */}
            <nav className="flex flex-col items-center gap-3">
              <Tooltip text="Downloader" position="right">
                <button
                  onClick={() => setActiveTab('downloader')}
                  className={`w-12 h-12 rounded-2xl border-3 flex items-center justify-center transition-all duration-150 ${
                    activeTab === 'downloader'
                      ? 'bg-oshipink text-buttontext border-gameborder shadow-game-thin scale-105'
                      : 'bg-panel text-ink border-transparent hover:border-subtleborder hover:text-ink'
                  }`}
                  aria-label="Downloader"
                >
                  <Download className="w-5 h-5" />
                </button>
              </Tooltip>

              {settings.enableKhinsider && (
                <Tooltip text="Game Music (Khinsider)" position="right">
                  <button
                    onClick={() => setActiveTab('khinsider')}
                    className={`w-12 h-12 rounded-2xl border-3 flex items-center justify-center transition-all duration-150 ${
                      activeTab === 'khinsider'
                        ? 'bg-oshipink text-buttontext border-gameborder shadow-game-thin scale-105'
                        : 'bg-panel text-ink border-transparent hover:border-subtleborder hover:text-ink'
                    }`}
                    aria-label="Game Music (Khinsider)"
                  >
                    <Library className="w-5 h-5" />
                  </button>
                </Tooltip>
              )}

              {settings.enableAnimeThemes && (
                <Tooltip text="Anime Song Database" position="right">
                  <button
                    onClick={() => setActiveTab('animethemes')}
                    className={`w-12 h-12 rounded-2xl border-3 flex items-center justify-center transition-all duration-150 ${
                      activeTab === 'animethemes'
                        ? 'bg-oshipink text-buttontext border-gameborder shadow-game-thin scale-105'
                        : 'bg-panel text-ink border-transparent hover:border-subtleborder hover:text-ink'
                    }`}
                    aria-label="Anime Song Database"
                  >
                    <Tv className="w-5 h-5" />
                  </button>
                </Tooltip>
              )}

              <Tooltip text="Cue" position="right">
                <button
                  onClick={() => setActiveTab('cue')}
                  className={`relative w-12 h-12 rounded-2xl border-3 flex items-center justify-center transition-all duration-150 ${
                    activeTab === 'cue'
                      ? 'bg-oshipink text-buttontext border-gameborder shadow-game-thin scale-105'
                      : 'bg-panel text-ink border-transparent hover:border-subtleborder hover:text-ink'
                  }`}
                  aria-label="Cue"
                >
                  <Disc3 className="w-5 h-5" />
                  {sessionCueCount > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-toska text-panel text-[10px] font-mono font-black flex items-center justify-center">
                      {sessionCueCount}
                    </span>
                  )}
                </button>
              </Tooltip>

              <Tooltip text="Audio Studio" position="right">
                <button
                  onClick={() => setActiveTab('studio')}
                  className={`w-12 h-12 rounded-2xl border-3 flex items-center justify-center transition-all duration-150 ${
                    activeTab === 'studio'
                      ? 'bg-oshipink text-buttontext border-gameborder shadow-game-thin scale-105'
                      : 'bg-panel text-ink border-transparent hover:border-subtleborder hover:text-ink'
                  }`}
                  aria-label="Audio Studio"
                >
                  <Sliders className="w-5 h-5" />
                </button>
              </Tooltip>

              <Tooltip text="Batch Renamer" position="right">
                <button
                  onClick={() => setActiveTab('rename')}
                  className={`w-12 h-12 rounded-2xl border-3 flex items-center justify-center transition-all duration-150 ${
                    activeTab === 'rename'
                      ? 'bg-oshipink text-buttontext border-gameborder shadow-game-thin scale-105'
                      : 'bg-panel text-ink border-transparent hover:border-subtleborder hover:text-ink'
                  }`}
                  aria-label="Batch Renamer"
                >
                  <Edit3 className="w-5 h-5" />
                </button>
              </Tooltip>
            </nav>
          </div>

          {/* Bottom Rail Actions: Settings */}
          <div className="flex flex-col items-center gap-3">
            <Tooltip text="Settings" position="right">
              <button
                onClick={() => setActiveTab('settings')}
                className={`w-12 h-12 rounded-2xl border-3 flex items-center justify-center transition-all duration-150 ${
                  activeTab === 'settings'
                    ? 'bg-oshipink text-buttontext border-gameborder shadow-game-thin scale-105'
                    : 'bg-panel text-ink border-transparent hover:border-subtleborder'
                }`}
                aria-label="Settings"
              >
                <Settings className="w-5 h-5" />
              </button>
            </Tooltip>
          </div>
        </aside>

        {/* WORKSPACE & HUD COLUMN */}
        <div className="flex flex-col flex-1 h-full min-h-0 overflow-hidden">
          {/* TOP STATUS HUD */}
          <header className="z-20 flex items-center justify-between flex-none w-full px-4 lg:px-8 py-3 bg-appbg border-b-2 border-subtleborder">
            <div className="flex items-center gap-3">
              {/* Mobile App Icon */}
              <div className="lg:hidden w-8 h-8 rounded-xl border-2 border-gameborder bg-panel overflow-hidden p-0.5 flex items-center justify-center shrink-0">
                <img src={appIcon} alt="ElToolkit" className="w-full h-full object-contain rounded-lg" />
              </div>

              <div>
                <h1 className="text-base lg:text-lg font-black leading-tight font-zen text-ink">
                  {activeTab === 'downloader' && 'Media Downloader'}
                  {activeTab === 'khinsider' && 'Game Music (Khinsider)'}
                  {activeTab === 'animethemes' && 'Anime Song Database'}
                  {activeTab === 'cue' && 'Cue'}
                  {activeTab === 'studio' && 'Audio Studio'}
                  {activeTab === 'rename' && 'Batch Renamer'}
                  {activeTab === 'settings' && 'Settings'}
                </h1>
                <p className="text-[10px] font-mono text-muted uppercase tracking-wider hidden sm:block">
                  ElToolkit Media Workstation
                </p>
              </div>
            </div>

            {/* Right Status Badges & Controls */}
            <div className="flex items-center gap-2">
              {availableUpdate && availableUpdate.hasUpdate && (
                <button
                  onClick={() => setShowUpdateModal(true)}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl border-2 border-toska/60 bg-panel text-toska hover:border-toska transition-colors shadow-sm"
                  title="New update available — click to view changes and install"
                >
                  <ArrowUpCircle className="w-3.5 h-3.5" />
                  <span className="text-[11px] font-bold">v{availableUpdate.latestVersion}</span>
                </button>
              )}
              <button
                onClick={() => setActiveTab('settings')}
                className="flex items-center gap-1.5 px-3 py-1 rounded-xl border-2 border-gameborder bg-panel text-ink hover:border-oshipink transition-colors shadow-sm"
                title="Click to configure cookies in Settings"
              >
                {settings.cookiesFilePath || settings.browserForCookies ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-toska shrink-0" />
                    <span className="text-[10px] font-mono font-bold">Cookies Attached</span>
                  </>
                ) : (
                  <span className="text-[10px] font-mono text-muted font-bold">Public Mode</span>
                )}
              </button>

              {/* Theme Toggle */}
              <button
                onClick={() => updateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })}
                className="p-1.5 rounded-xl border-2 border-gameborder bg-panel text-ink hover:text-oshipink transition-colors"
                title="Toggle theme"
                aria-label="Toggle theme"
              >
                {settings.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>

              {/* Terminal Logs Toggle */}
              <button
                onClick={() => {
                  setHasTerminalError(false);
                  window.dispatchEvent(new CustomEvent('toolkit-toggle-terminal'));
                }}
                className="relative p-1.5 rounded-xl border-2 border-gameborder bg-panel text-ink hover:text-oshipink transition-colors"
                title="Toggle System Logs"
                aria-label="Toggle System Logs"
              >
                <Terminal className="w-4 h-4" />
                {hasTerminalError && (
                  <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-rose-500 rounded-full ring-2 ring-panel" />
                )}
              </button>
            </div>
          </header>

          {/* MAIN STAGE */}
          <main className="flex-1 w-full min-h-0 px-3 lg:px-8 py-3 pb-20 lg:pb-4 overflow-hidden">
            <div className="w-full h-full relative">
              <div className={activeTab === 'downloader' ? 'h-full w-full' : 'hidden'}>
                <DownloaderView />
              </div>
              {settings.enableKhinsider && (
                <div className={activeTab === 'khinsider' ? 'h-full w-full' : 'hidden'}>
                  <Suspense fallback={null}>
                    <KhinsiderView />
                  </Suspense>
                </div>
              )}
              {settings.enableAnimeThemes && (
                <div className={activeTab === 'animethemes' ? 'h-full w-full' : 'hidden'}>
                  <Suspense fallback={null}>
                    <AnimeThemesView />
                  </Suspense>
                </div>
              )}
              <div className={activeTab === 'cue' ? 'h-full w-full' : 'hidden'}>
                <Suspense fallback={null}>
                  <CueView isActive={activeTab === 'cue'} />
                </Suspense>
              </div>
              <div className={activeTab === 'studio' ? 'h-full w-full' : 'hidden'}>
                <Suspense fallback={null}>
                  <AudioStudioView isActive={activeTab === 'studio'} />
                </Suspense>
              </div>
              {activeTab === 'rename' && (
                <div className="h-full w-full">
                  <RenameView isActive />
                </div>
              )}
              {activeTab === 'settings' && (
                <div className="h-full w-full">
                  <SettingsView />
                </div>
              )}
            </div>
          </main>
        </div>
      </div>

      {/* MOBILE ARCADE BOTTOM DOCK (< 1024px) */}
      <nav className="flex lg:hidden fixed bottom-0 left-0 right-0 h-16 bg-panel border-t-2 border-subtleborder z-40 items-center justify-around safe-pb shadow-[0_-4px_16px_rgba(0,0,0,0.15)] px-2">
        <button
          onClick={() => setActiveTab('downloader')}
          className={`flex-1 h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 font-zen text-[10px] font-bold transition-colors ${
            activeTab === 'downloader' ? 'text-oshipink font-black' : 'text-muted hover:text-ink'
          }`}
        >
          <Download className="w-4 h-4 shrink-0" />
          <span>Downloader</span>
        </button>

        {settings.enableKhinsider && (
          <button
            onClick={() => setActiveTab('khinsider')}
            className={`flex-1 h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 font-zen text-[10px] font-bold transition-colors ${
              activeTab === 'khinsider' ? 'text-oshipink font-black' : 'text-muted hover:text-ink'
            }`}
          >
            <Library className="w-4 h-4 shrink-0" />
            <span>Music</span>
          </button>
        )}

        {settings.enableAnimeThemes && (
          <button
            onClick={() => setActiveTab('animethemes')}
            className={`flex-1 h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 font-zen text-[10px] font-bold transition-colors ${
              activeTab === 'animethemes' ? 'text-oshipink font-black' : 'text-muted hover:text-ink'
            }`}
          >
            <Tv className="w-4 h-4 shrink-0" />
            <span>Themes</span>
          </button>
        )}

        <button
          onClick={() => setActiveTab('cue')}
          className={`flex-1 h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 font-zen text-[10px] font-bold transition-colors ${
            activeTab === 'cue' ? 'text-oshipink font-black' : 'text-muted hover:text-ink'
          }`}
        >
          <Disc3 className="w-4 h-4 shrink-0" />
          <span>Cue</span>
        </button>

        <button
          onClick={() => setActiveTab('studio')}
          className={`flex-1 h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 font-zen text-[10px] font-bold transition-all ${
            activeTab === 'studio' ? 'text-oshipink font-black scale-105' : 'text-muted hover:text-ink'
          }`}
        >
          <Sliders className="w-4 h-4 shrink-0" />
          <span>Studio</span>
        </button>

        <button
          onClick={() => setActiveTab('rename')}
          className={`flex-1 h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 font-zen text-[10px] font-bold transition-all ${
            activeTab === 'rename' ? 'text-oshipink font-black scale-105' : 'text-muted hover:text-ink'
          }`}
        >
          <Edit3 className="w-4 h-4 shrink-0" />
          <span>Rename</span>
        </button>

        <button
          onClick={() => setActiveTab('settings')}
          className={`flex-1 h-12 rounded-xl flex flex-col items-center justify-center gap-0.5 font-zen text-[10px] font-bold transition-all ${
            activeTab === 'settings' ? 'text-oshipink font-black scale-105' : 'text-muted hover:text-ink'
          }`}
        >
          <Settings className="w-4 h-4 shrink-0" />
          <span>Settings</span>
        </button>
      </nav>

      {/* Terminal Log Footer / Drawer */}
      <div className="z-30 flex-none">
        <TerminalLogView />
      </div>

      {/* App Update Available Modal */}
      {showUpdateModal && availableUpdate && availableUpdate.hasUpdate && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          onClick={() => {
            if (!isInstallingUpdate) setShowUpdateModal(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="app-update-modal-title"
        >
          <div
            className="w-full max-w-lg rounded-2xl border-4 border-ink bg-panel p-5 text-ink shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border-2 border-ink bg-softtoska text-toska">
                  <ArrowUpCircle className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="app-update-modal-title" className="text-sm font-zen font-black uppercase tracking-wider">
                    Update Available: v{availableUpdate.latestVersion}
                  </h3>
                  <p className="text-[11px] font-mono text-muted">
                    Current version: v{availableUpdate.currentVersion}
                  </p>
                </div>
              </div>
              {!isInstallingUpdate && (
                <button
                  type="button"
                  onClick={() => setShowUpdateModal(false)}
                  className="p-1 rounded-lg text-muted hover:text-ink hover:bg-softpink/40 transition-colors"
                  aria-label="Close update dialog"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="mt-4">
              <div className="text-[11px] font-mono font-black uppercase tracking-wider text-muted mb-1.5">
                What&apos;s New / Changes
              </div>
              <div className="max-h-48 overflow-y-auto rounded-xl border-2 border-subtleborder bg-appbg/60 p-3 text-xs font-mono text-ink whitespace-pre-wrap leading-relaxed">
                {availableUpdate.notes?.trim() || 'Bug fixes, speed improvements, and stability updates.'}
              </div>
            </div>

            {isInstallingUpdate && (
              <div className="mt-3">
                <div className="flex items-center justify-between text-[11px] font-mono text-muted mb-1">
                  <span>Downloading &amp; installing update...</span>
                  <span>{updateProgressPct !== null ? `${updateProgressPct}%` : '...'}</span>
                </div>
                <div className="h-2 w-full rounded-full bg-subtleborder overflow-hidden">
                  <div
                    className="h-full bg-toska transition-all duration-150"
                    style={{ width: `${updateProgressPct ?? 15}%` }}
                  />
                </div>
              </div>
            )}

            {updateInstallError && (
              <p className="mt-3 text-[11px] font-mono text-red-500">{updateInstallError}</p>
            )}

            <div className="mt-5 flex gap-2.5">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={isInstallingUpdate}
                onClick={() => setShowUpdateModal(false)}
                className="flex-1"
              >
                Later
              </Button>
              {availableUpdate.canInAppInstall && availableUpdate.updaterHandle ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={isInstallingUpdate}
                  onClick={async () => {
                    if (!availableUpdate.updaterHandle) return;
                    setIsInstallingUpdate(true);
                    setUpdateInstallError('');
                    setUpdateProgressPct(0);
                    try {
                      await installAppUpdate(availableUpdate.updaterHandle, (downloaded, total) => {
                        if (total && total > 0) {
                          setUpdateProgressPct(Math.min(100, Math.round((downloaded / total) * 100)));
                        }
                      });
                    } catch (err) {
                      setUpdateInstallError(String(err));
                      setIsInstallingUpdate(false);
                    }
                  }}
                  className="flex-1"
                >
                  {isInstallingUpdate ? 'Installing...' : 'Install & Restart'}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    void open(availableUpdate.releaseUrl);
                  }}
                  className="flex-1"
                >
                  Download Update
                </Button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
