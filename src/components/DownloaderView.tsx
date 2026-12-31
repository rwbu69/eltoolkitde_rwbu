import { useState, useEffect, useRef } from 'react';
import pLimit from 'p-limit';
import { Download, FolderOpen, Target, Gauge, FileVideo, AlertTriangle, RotateCw, XCircle, Check, Trash2, Globe, Music2, ArrowRight, type LucideIcon } from 'lucide-react';
import { Youtube, Twitter, Twitch } from 'lucide-brands';
import { useAppStore } from '../store/useAppStore';
import { YtDlpService, type VideoInfo } from '../services/ytdlp';
import { PageLayout, Column, Panel, PanelScrollArea, FormLabel, PanelHeader } from './ui/Layout';
import { CustomSelect } from './ui/CustomSelect';
import { Button } from './ui/Button';
import { PathPicker } from './ui/PathPicker';
import { Tabs } from './ui/Tabs';
import { ProgressBar } from './ui/ProgressBar';
import { InlineNotice } from './ui/InlineNotice';
import { parseYtDlpError } from '../config/uiText';
import { AUDIO_BITRATE_OPTIONS, VIDEO_QUALITY_OPTIONS, type AudioBitrate, type VideoQuality } from '../config/mediaSettings';
import { showToast } from './ui/Toast';
import { QueueItemCard } from './downloader/QueueItemCard';

const MAX_PLAYLIST_ITEMS = 500;

interface SupportedPlatform {
  readonly name: string;
  readonly description: string;
  readonly icon: LucideIcon;
}

const SUPPORTED_PLATFORMS: readonly SupportedPlatform[] = [
  {
    name: 'YouTube',
    description: 'Videos & Playlists',
    icon: Youtube,
  },
  {
    name: 'TikTok',
    description: 'Direct media',
    icon: Music2,
  },
  {
    name: 'Twitter / X',
    description: 'HD Video clips',
    icon: Twitter,
  },
  {
    name: 'Twitch',
    description: 'Clips & VODs',
    icon: Twitch,
  },
] as const;

export default function DownloaderView() {
  const settings = useAppStore(s => s.settings);
  const updateSettings = useAppStore(s => s.updateSettings);
  const queue = useAppStore(s => s.queue);
  const isQueuePaused = useAppStore(s => s.isQueuePaused);
  const pauseReason = useAppStore(s => s.pauseReason);
  const resumeQueue = useAppStore(s => s.resumeQueue);
  const addToQueue = useAppStore(s => s.addToQueue);
  const addBatchToQueue = useAppStore(s => s.addBatchToQueue);
  const retryItem = useAppStore(s => s.retryItem);
  const retryFailed = useAppStore(s => s.retryFailed);
  const cancelItem = useAppStore(s => s.cancelItem);
  const cancelAllDownloads = useAppStore(s => s.cancelAllDownloads);
  const removeFromQueue = useAppStore(s => s.removeFromQueue);
  const clearCompleted = useAppStore(s => s.clearCompleted);

  const [urlsInput, setUrlsInput] = useState('');
  const [format, setFormat] = useState<'mp4' | 'mp3' | 'video-only'>('mp4');
  const [outputDir, setOutputDir] = useState<string>(settings.defaultOutputDir || '');
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspectStatus, setInspectStatus] = useState<{
    completed: number;
    total: number;
    currentLabel: string;
  } | null>(null);
  const inspectAbortRef = useRef<AbortController | null>(null);
  const [confirmation, setConfirmation] = useState<{ urls: string[]; infos: VideoInfo[]; totalItems: number } | null>(null);
  const [notice, setNotice] = useState<string>('');
  const [queueFilter, setQueueFilter] = useState<'all' | 'active' | 'failed' | 'completed'>('all');

  useEffect(() => {
    if (!outputDir && settings.defaultOutputDir) {
      setOutputDir(settings.defaultOutputDir);
    }
  }, [outputDir, settings.defaultOutputDir]);

  const parseUrls = () => urlsInput
    .split(/[\n\s]+/)
    .map(u => u.trim())
    .filter(u => u.length > 0);

  const getUniqueUrls = (urls: string[]) => [...new Set(urls)];

  useEffect(() => {
    if (!confirmation) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConfirmation(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirmation]);

  const queueInspectedUrls = (urls: string[], infos: VideoInfo[]) => {
    infos.forEach((info, index) => {
      const url = urls[index];
      if (info.isPlaylist && info.entries && info.entries.length > 0) {
        addBatchToQueue(
          info.entries.map(e => ({
            url: e.url || (e.id && e.id.length === 11 ? `https://www.youtube.com/watch?v=${e.id}` : e.id),
            title: e.title || e.id,
            thumbnail: e.thumbnail,
          })),
          format,
          undefined,
          info.title
        );
      } else {
        addToQueue(url, format, false, undefined, info.title, info.thumbnail);
      }
    });
    setUrlsInput('');
    setConfirmation(null);
    setNotice('');
  };

  const handleDownload = async () => {
    if (!urlsInput.trim() || !outputDir) {
      showToast(!outputDir ? 'Select an output folder before queueing downloads.' : 'Paste at least one media URL.', 'warning');
      return;
    }

    const enteredUrls = parseUrls();
    const urls = getUniqueUrls(enteredUrls);
    if (urls.length === 0) {
      showToast('Enter at least one valid-looking URL.', 'warning');
      return;
    }
    const abortController = new AbortController();
    inspectAbortRef.current = abortController;
    setIsInspecting(true);
    setInspectStatus({
      completed: 0,
      total: urls.length,
      currentLabel: 'Starting metadata check...',
    });
    setNotice(enteredUrls.length !== urls.length
      ? `${enteredUrls.length - urls.length} duplicate URL(s) removed before inspection.`
      : '');
    try {
      const limit = pLimit(3);
      let completed = 0;
      const getHostLabel = (rawUrl: string) => {
        try {
          return new URL(rawUrl).hostname.replace(/^www\./, '');
        } catch {
          return 'media link';
        }
      };

      const infos = await Promise.all(
        urls.map((rawUrl) =>
          limit(async () => {
            if (abortController.signal.aborted) {
              throw new Error('Link inspection cancelled');
            }
            const host = getHostLabel(rawUrl);
            setInspectStatus({
              completed,
              total: urls.length,
              currentLabel: `Resolving metadata from ${host}...`,
            });
            const info = await YtDlpService.fetchVideoInfo(
              rawUrl,
              settings.cookiesFilePath,
              settings.browserForCookies,
              abortController.signal,
            );
            completed += 1;
            setInspectStatus({
              completed,
              total: urls.length,
              currentLabel: completed < urls.length
                ? `Checked ${completed}/${urls.length} link(s)...`
                : 'Preparing queue...',
            });
            return info;
          })
        )
      );
      if (abortController.signal.aborted) return;

      const totalItems = infos.reduce((total, info) => total + (info.isPlaylist ? info.entries?.length ?? 0 : 1), 0);
      if (totalItems > MAX_PLAYLIST_ITEMS) {
        showToast(`This batch contains ${totalItems} items.`, 'warning', `The maximum supported playlist size is ${MAX_PLAYLIST_ITEMS}.`);
        return;
      }
      const needsConfirmation = urls.length > 1 || infos.some(info => info.isPlaylist) || totalItems > 10;
      if (needsConfirmation) {
        setConfirmation({ urls, infos, totalItems });
      } else {
        queueInspectedUrls(urls, infos);
      }
    } catch (error) {
      if (abortController.signal.aborted) {
        showToast('Link check cancelled.', 'info');
        return;
      }
      const friendly = parseYtDlpError(error, 'The links could not be checked.');
      showToast(friendly.message, 'error', friendly.detail);
      if (friendly.isRateLimit) {
        setNotice(friendly.detail || friendly.message);
      }
    } finally {
      inspectAbortRef.current = null;
      setIsInspecting(false);
      setInspectStatus(null);
    }
  };

  const pendingCount = queue.filter(q => q.status === 'pending' || q.status === 'fetching').length;
  const downloadingCount = queue.filter(q => q.status === 'downloading' || q.status === 'processing').length;
  const completedCount = queue.filter(q => q.status === 'done').length;
  const failedCount = queue.filter(q => q.status === 'error').length;
  const canceledCount = queue.filter(q => q.status === 'canceled').length;
  const totalCount = queue.length;
  const finishedCount = queue.filter(q => q.status === 'done' || q.status === 'error' || q.status === 'canceled' || q.status === 'expanded').length;
  const overallProgress = totalCount === 0 ? 0 : Math.round((finishedCount / totalCount) * 100);
  const visibleQueue = queue.filter((item) => {
    if (queueFilter === 'active') return item.status === 'pending' || item.status === 'fetching' || item.status === 'downloading' || item.status === 'processing';
    if (queueFilter === 'failed') return item.status === 'error' || item.status === 'canceled';
    if (queueFilter === 'completed') return item.status === 'done' || item.status === 'expanded';
    return true;
  });
  const hasActiveDownloads = queue.some(q => q.status === 'pending' || q.status === 'fetching' || q.status === 'downloading' || q.status === 'processing');
  const urlsCount = parseUrls().length;

  return (
    <div className="flex flex-col w-full h-full min-h-0">
      <div className="flex-1 min-h-0 w-full">
        <PageLayout>
          {/* LEFT COLUMN: Input & Config */}
          <Column>
            <div className="flex items-center justify-between px-1 select-none">
              <div className="flex items-center gap-1.5">
                <Download className="w-4 h-4 text-oshipink" />
                <span className="text-xs font-mono font-bold uppercase tracking-wider text-ink">Download Setup</span>
              </div>
            </div>

            <Panel className="flex-1 flex flex-col min-w-0">
              <PanelScrollArea className="flex flex-col gap-4">
                {/* Target URL */}
                <div className="space-y-1.5">
                  <FormLabel text="Media URL(s)" icon={Target} />
                  <textarea
                    value={urlsInput}
                    onChange={(e) => setUrlsInput(e.target.value)}
                    placeholder="Paste YouTube, TikTok, X, Twitch, or media links (separated by spaces or newlines)..."
                    className="game-input !h-auto min-h-[110px] py-2.5 resize-y w-full text-xs font-mono"
                  />
                </div>

                {/* 2x2 Unified Media Controls Grid */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Row 1, Col 1: Format */}
                  <div className="min-w-0 flex flex-col">
                    <FormLabel text="Format" icon={FileVideo} iconColor="text-toska" />
                    <Tabs
                      options={[
                        { value: 'mp4', label: 'MP4' },
                        { value: 'mp3', label: 'MP3' },
                        { value: 'video-only', label: 'Video only' }
                      ]}
                      value={format}
                      onChange={(val) => setFormat(val as any)}
                    />
                  </div>

                  {/* Row 1, Col 2: Resolution / Bitrate */}
                  <div className="min-w-0 flex flex-col">
                    {format !== 'mp3' ? (
                      <>
                        <FormLabel text="Video resolution" icon={Gauge} iconColor="text-toska" />
                        <CustomSelect
                          options={[...VIDEO_QUALITY_OPTIONS]}
                          value={settings.defaultVideoQuality}
                          onChange={(val) => updateSettings({ defaultVideoQuality: val as VideoQuality })}
                          className="w-full shrink-0"
                        />
                      </>
                    ) : (
                      <>
                        <FormLabel text="Audio bitrate" icon={Gauge} iconColor="text-toska" />
                        <CustomSelect
                          options={[...AUDIO_BITRATE_OPTIONS]}
                          value={settings.defaultAudioBitrate}
                          onChange={(val) => updateSettings({ defaultAudioBitrate: val as AudioBitrate })}
                          className="w-full shrink-0"
                        />
                      </>
                    )}
                  </div>

                  {/* Row 2: Output folder (full width) */}
                  <div className="min-w-0 flex flex-col sm:col-span-2">
                    <FormLabel text="Output folder" icon={FolderOpen} iconColor="text-toska" />
                    <PathPicker
                      value={outputDir}
                      onChange={(path) => { setOutputDir(path); updateSettings({ defaultOutputDir: path }); }}
                      placeholder="Select output folder..."
                      directory={true}
                    />
                  </div>
                </div>
              </PanelScrollArea>

              {/* Action Buttons */}
              <div className="pt-3 mt-3 border-t-2 border-subtleborder shrink-0 space-y-2.5">
                {isInspecting && inspectStatus && (
                  <div className="rounded-xl border-2 border-toska/50 bg-softtoska/40 px-3 py-2.5 text-ink">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                      <span className="truncate font-bold">{inspectStatus.currentLabel}</span>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-muted">
                          {inspectStatus.completed}/{inspectStatus.total}
                        </span>
                        <button
                          type="button"
                          onClick={() => inspectAbortRef.current?.abort()}
                          className="rounded-md border border-red-400/60 bg-panel px-2 py-0.5 text-[10px] font-black uppercase text-red-400 hover:bg-red-500/10 transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-subtleborder">
                      <div
                        className={`h-full bg-toska transition-all duration-200 ${inspectStatus.total === 1 || inspectStatus.completed === 0 ? 'animate-pulse' : ''}`}
                        style={{
                          width: inspectStatus.total > 1 && inspectStatus.completed > 0
                            ? `${Math.round((inspectStatus.completed / inspectStatus.total) * 100)}%`
                            : '100%',
                        }}
                      />
                    </div>
                  </div>
                )}
                <Button
                  variant="primary"
                  size="lg"
                  fullWidth
                  onClick={handleDownload}
                  disabled={!urlsInput.trim() || !outputDir || isInspecting}
                  icon={Download}
                >
                  {isInspecting
                    ? `Checking links (${inspectStatus?.completed ?? 0}/${inspectStatus?.total ?? urlsCount})...`
                    : `Check links${urlsCount ? ` (${urlsCount})` : ''}`}
                </Button>
                {notice && (
                  <InlineNotice message={notice} tone="error" />
                )}
              </div>
            </Panel>
          </Column>

          {/* RIGHT COLUMN: Global Queue Status */}
          <Column isSidebar>
            <div className="flex items-center justify-between px-1 select-none">
              <div className="flex items-center gap-1.5">
                <Target className="w-4 h-4 text-toska" />
                <span className="text-xs font-mono font-bold uppercase tracking-wider text-ink">Active Queue</span>
              </div>
              {totalCount > 0 && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-panel border-2 border-subtleborder text-oshipink">
                  {finishedCount}/{totalCount} done
                </span>
              )}
            </div>

            <Panel className="gap-3 bg-appbg flex-1 min-h-min xl:min-h-0" noPadding>
              {totalCount > 0 ? (
                <>
                  <PanelHeader className="flex-col items-stretch gap-3">
                    {/* Top Queue Filter and Counts */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-mono font-bold text-muted uppercase">Filter:</span>
                        <CustomSelect
                          options={[
                            { value: 'all', label: `All items (${totalCount})` },
                            { value: 'active', label: `Active (${downloadingCount + pendingCount})` },
                            { value: 'completed', label: `Completed (${completedCount})` },
                            { value: 'failed', label: `Failed (${failedCount + canceledCount})` },
                          ]}
                          value={queueFilter}
                          onChange={(val) => setQueueFilter(val as typeof queueFilter)}
                          className="w-40 shrink-0"
                        />
                      </div>

                      {/* Compact Metrics Row */}
                      <div className="flex items-center gap-2 font-mono text-[10px] font-bold">
                        {downloadingCount > 0 && (
                          <span className="text-toska">{downloadingCount} act</span>
                        )}
                        {pendingCount > 0 && (
                          <span className="text-ink">{pendingCount} pen</span>
                        )}
                        {completedCount > 0 && (
                          <span className="text-toska">{completedCount} ok</span>
                        )}
                        {failedCount > 0 && (
                          <span className="text-oshipink">{failedCount} err</span>
                        )}
                      </div>
                    </div>

                    {/* Batch Progress */}
                    <div className="space-y-1">
                      <div className="flex justify-between text-[9px] font-mono font-bold text-muted uppercase">
                        <span>Batch progress</span>
                        <span>{finishedCount}/{totalCount} · {overallProgress}%</span>
                      </div>
                      <ProgressBar percent={overallProgress} status={overallProgress === 100 ? 'done' : 'downloading'} />
                    </div>

                    {/* Batch Controls */}
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={cancelAllDownloads}
                        disabled={!hasActiveDownloads}
                        className="w-full"
                        icon={XCircle}
                        title="Stops active downloads and prevents pending downloads from starting"
                      >
                        Cancel active
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={retryFailed}
                        disabled={failedCount === 0}
                        className="w-full"
                        icon={RotateCw}
                        title="Retries failed items"
                      >
                        Retry failed
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => clearCompleted(['done', 'expanded'])}
                        disabled={!queue.some(q => q.status === 'done' || q.status === 'expanded')}
                        className="w-full"
                        icon={Check}
                        title="Removes completed downloads"
                      >
                        Clear finished
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => clearCompleted(['error', 'canceled'])}
                        disabled={failedCount === 0 && canceledCount === 0}
                        className="w-full"
                        icon={Trash2}
                        title="Removes failed and canceled queue records"
                      >
                        Clear issues
                      </Button>
                    </div>
                  </PanelHeader>

                  <PanelScrollArea className="flex flex-col gap-2 h-full p-2.5">
                    {isQueuePaused && (
                      <div className="rounded-xl border-2 border-oshipink bg-softpink p-3 text-ink shadow-game-thin">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-start gap-2">
                            <AlertTriangle className="w-4 h-4 shrink-0 text-oshipink mt-0.5" />
                            <div className="text-[11px] font-mono">
                              <p className="font-bold text-oshipink uppercase tracking-wider">Queue Paused</p>
                              <p className="mt-0.5 text-ink font-medium">{pauseReason || 'Rate limit detected. Queue paused to protect your IP.'}</p>
                              <p className="mt-1 text-[10px] text-muted">Wait a few minutes, or attach cookies in Settings to resume.</p>
                            </div>
                          </div>
                          <Button
                            variant="primary"
                            onClick={resumeQueue}
                            className="h-8 text-[10px] px-3 shrink-0"
                          >
                            Resume
                          </Button>
                        </div>
                      </div>
                    )}
                    {visibleQueue.length === 0 ? (
                      <div className="flex-1 flex flex-col items-center justify-center opacity-40 text-ink py-10">
                        <span className="font-zen font-bold text-sm">No items match this filter</span>
                        <span className="font-mono text-[10px] mt-1">Switch filter to 'All items' to view the queue.</span>
                      </div>
                    ) : (
                      [...visibleQueue].reverse().map((item) => (
                        <QueueItemCard
                          key={item.id}
                          item={item}
                          onCancel={cancelItem}
                          onRetry={retryItem}
                          onRemove={removeFromQueue}
                        />
                      ))
                    )}
                  </PanelScrollArea>
                </>
              ) : (
                /* Information & Quick Reference Panel when Queue is Idle */
                <div className="flex flex-col h-full p-4 sm:p-5 justify-between overflow-y-auto min-h-0">
                  <div>
                    <div className="flex items-center gap-2.5 mb-3.5">
                      <div className="w-8 h-8 rounded-xl bg-panel/80 border border-subtleborder/70 flex items-center justify-center text-toska shrink-0">
                        <Globe className="w-4 h-4" aria-hidden="true" />
                      </div>
                      <div className="min-w-0">
                        <h4 className="font-inter font-semibold text-xs text-ink truncate">Supported Platforms</h4>
                        <p className="font-inter text-[11px] text-muted truncate">Powered by yt-dlp media engine</p>
                      </div>
                    </div>

                    <ul className="grid grid-cols-2 gap-2 mb-3.5 list-none p-0 m-0" aria-label="Supported media platforms">
                      {SUPPORTED_PLATFORMS.map((platform) => {
                        const Icon = platform.icon;
                        return (
                          <li
                            key={platform.name}
                            className="h-[58px] px-3 py-2 rounded-xl bg-panel/70 border border-subtleborder/70 flex items-center gap-2.5 min-w-0"
                          >
                            <div className="w-7 h-7 rounded-lg bg-appbg/60 border border-subtleborder/40 flex items-center justify-center text-muted shrink-0">
                              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                            </div>
                            <div className="min-w-0 flex flex-col justify-center">
                              <span className="font-inter font-semibold text-xs text-ink truncate leading-tight">
                                {platform.name}
                              </span>
                              <span className="font-inter text-[10px] text-muted truncate leading-tight mt-0.5">
                                {platform.description}
                              </span>
                            </div>
                          </li>
                        );
                      })}
                    </ul>

                    <div className="p-4 rounded-xl border border-dashed border-subtleborder/80 bg-panel/30 flex flex-col items-center justify-center text-center">
                      <h5 className="font-inter font-semibold text-xs text-ink">Ready to download</h5>
                      <p className="font-inter text-[11px] text-muted mt-1 leading-relaxed max-w-[240px]">
                        Paste media links on the left to inspect streams and start downloading.
                      </p>
                      <ol className="flex items-center justify-center flex-wrap gap-1.5 mt-3 pt-2.5 border-t border-subtleborder/50 text-[10px] font-inter text-muted w-full list-none p-0 m-0" aria-label="Download workflow steps">
                        <li className="flex items-center gap-1">
                          <span className="font-semibold text-ink">1.</span>
                          <span>Paste link</span>
                        </li>
                        <ArrowRight className="w-2.5 h-2.5 text-muted/50 shrink-0" aria-hidden="true" />
                        <li className="flex items-center gap-1">
                          <span className="font-semibold text-ink">2.</span>
                          <span>Check links</span>
                        </li>
                        <ArrowRight className="w-2.5 h-2.5 text-muted/50 shrink-0" aria-hidden="true" />
                        <li className="flex items-center gap-1">
                          <span className="font-semibold text-ink">3.</span>
                          <span>Download</span>
                        </li>
                      </ol>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-subtleborder flex items-center justify-between text-[10px] font-mono text-muted">
                    <span>Queue status: Idle</span>
                    <span>0 items</span>
                  </div>
                </div>
              )}
            </Panel>
          </Column>
        </PageLayout>
      </div>
      {confirmation && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          onClick={() => setConfirmation(null)}
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-download-title"
        >
          <div
            className="w-full max-w-md rounded-2xl border-4 border-ink bg-panel p-5 text-ink shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border-2 border-ink bg-softtoska text-toska">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 id="confirm-download-title" className="text-sm font-black uppercase tracking-wider">
                  Confirm Download Batch
                </h3>
                <p className="mt-1.5 text-xs font-mono leading-relaxed">
                  Ready to queue approximately <span className="font-black text-toska">{confirmation.totalItems}</span> item(s) from{' '}
                  <span className="font-black">{confirmation.urls.length}</span> link(s) as{' '}
                  <span className="font-black uppercase">{format}</span>
                  {format === 'mp3' ? ` (${settings.defaultAudioBitrate})` : ` (${settings.defaultVideoQuality})`}.
                </p>
                {confirmation.infos.some(info => info.isPlaylist) && (
                  <p className="mt-2 rounded-lg border border-toska/40 bg-softtoska px-2.5 py-1.5 text-[11px] font-mono font-bold">
                    Playlist detected — entries will be queued individually.
                  </p>
                )}
              </div>
            </div>
            <div className="mt-5 flex gap-2.5">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setConfirmation(null)}
                className="flex-1"
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                autoFocus
                onClick={() => queueInspectedUrls(confirmation.urls, confirmation.infos)}
                className="flex-1"
              >
                Queue {confirmation.totalItems} Download{confirmation.totalItems === 1 ? '' : 's'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
