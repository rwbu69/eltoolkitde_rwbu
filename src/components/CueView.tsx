import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { FolderOpen, Pause, Play, Save, Square, X } from 'lucide-react';
import { useAppStore, type SessionCueTrack } from '../store/useAppStore';
import { Button } from './ui/Button';
import { PageLayout, Panel } from './ui/Layout';
import { showToast } from './ui/Toast';
import {
  formatCueTimestamp,
  generateBeatGrid,
  quantizeTime,
  rgbToCss,
  SERATO_CUE_COLORS,
  type HotCue,
  type SnapDivision,
} from '../utils/cueGrid';

interface CueTrackLoadDto {
  peaks: number[];
  duration_seconds: number;
  bpm: number;
  key?: string | null;
  camelot?: string | null;
  beats: number[];
  downbeats: number[];
  cues: {
    index: number;
    position_ms: number;
    color_rgb: [number, number, number];
    label: string;
  }[];
}

interface CachedTrackState {
  peaks: number[];
  duration: number;
  bpm: number;
  autoBpm: number;
  key: string | null;
  camelot: string | null;
  anchorSec: number;
  autoAnchorSec: number;
  cues: HotCue[];
}

const AUDIO_EXTENSIONS = ['mp3', 'wav', 'flac', 'm4a', 'ogg', 'aac'];

function isSupportedAudioPath(path: string): boolean {
  const ext = path.split('.').pop()?.toLowerCase() ?? '';
  return AUDIO_EXTENSIONS.includes(ext);
}

export default function CueView({ isActive = true }: { isActive?: boolean }) {
  const sessionCueTracks = useAppStore((s) => s.sessionCueTracks);
  const addSessionCueTrack = useAppStore((s) => s.addSessionCueTrack);
  const removeSessionCueTrack = useAppStore((s) => s.removeSessionCueTrack);
  const autoSyncDjBridgeFiles = useAppStore((s) => s.settings.autoSyncDjBridgeFiles);
  const defaultOutputDir = useAppStore((s) => s.settings.defaultOutputDir);

  const [selectedPath, setSelectedPath] = useState<string | null>(
    () => sessionCueTracks[0]?.path ?? null,
  );
  const [isLoadingTrack, setIsLoadingTrack] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [zoom, setZoom] = useState(2);
  const [isDragging, setIsDragging] = useState(false);
  const [currentTimeSec, setCurrentTimeSec] = useState(0);
  const [durationSec, setDurationSec] = useState(0);

  const [bpm, setBpm] = useState(120);
  const [autoBpm, setAutoBpm] = useState(120);
  const [anchorSec, setAnchorSec] = useState(0);
  const [autoAnchorSec, setAutoAnchorSec] = useState(0);
  const [keyName, setKeyName] = useState<string | null>(null);
  const [camelot, setCamelot] = useState<string | null>(null);

  const [quantizeEnabled, setQuantizeEnabled] = useState(true);
  const [snapDivision, setSnapDivision] = useState<SnapDivision>(1);
  const [cues, setCues] = useState<HotCue[]>([]);
  const [editingCueIdx, setEditingCueIdx] = useState<number | null>(null);
  const [editingLabel, setEditingLabel] = useState('');

  const deckCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const audioElRef = useRef<HTMLAudioElement | null>(null);
  const loadGenRef = useRef(0);
  const cacheRef = useRef<Map<string, CachedTrackState>>(new Map());
  const rafRef = useRef<number | null>(null);
  const dragStateRef = useRef<{ active: boolean; startX: number; startTime: number }>({
    active: false,
    startX: 0,
    startTime: 0,
  });

  // Refs for 60fps static-playhead canvas drawing without React re-renders
  const peaksRef = useRef<number[]>([]);
  const gridDataRef = useRef<{ beats: number[]; downbeats: number[] }>({ beats: [], downbeats: [] });
  const cuesRef = useRef<HotCue[]>([]);
  const durationRef = useRef(0);
  const zoomRef = useRef(2);
  const playheadRef = useRef(0);

  const activeGrid = useMemo(
    () => generateBeatGrid(bpm, anchorSec, durationSec),
    [bpm, anchorSec, durationSec],
  );

  useEffect(() => {
    gridDataRef.current = activeGrid;
  }, [activeGrid]);

  useEffect(() => {
    cuesRef.current = cues;
  }, [cues]);

  useEffect(() => {
    durationRef.current = durationSec;
  }, [durationSec]);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  // Auto-select first track if session list gets populated and nothing is selected
  useEffect(() => {
    if (!selectedPath && sessionCueTracks.length > 0) {
      setSelectedPath(sessionCueTracks[0].path);
    } else if (selectedPath && !sessionCueTracks.some((t) => t.path === selectedPath)) {
      setSelectedPath(sessionCueTracks[0]?.path ?? null);
    }
  }, [sessionCueTracks, selectedPath]);

  // Tauri file drag-and-drop support
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void getCurrentWindow()
      .onDragDropEvent((event) => {
        if (event.payload.type === 'drop') {
          const audioPaths = event.payload.paths.filter(isSupportedAudioPath);
          if (audioPaths.length === 0) return;
          for (const p of audioPaths) {
            const title = p.split(/[/\\]/).pop()?.replace(/\.[^/.]+$/, '') || 'Audio Track';
            addSessionCueTrack({ path: p, title, source: 'local' });
          }
          setSelectedPath(audioPaths[0]);
        }
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      unlisten?.();
    };
  }, [addSessionCueTrack]);

  // 60fps scrolling waveform + beatgrid + cues around a STATIC centered playhead
  const drawDeck = useCallback(() => {
    const canvas = deckCanvasRef.current;
    const dur = durationRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    if (width <= 0 || height <= 0) return;

    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const centerX = width / 2;

    if (dur <= 0) {
      ctx.strokeStyle = 'rgba(245, 224, 220, 0.4)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(centerX, 0);
      ctx.lineTo(centerX, height);
      ctx.stroke();
      return;
    }

    const audio = audioElRef.current;
    const centerTime = audio && !dragStateRef.current.active ? audio.currentTime : playheadRef.current;
    playheadRef.current = centerTime;

    // Visible window: 24s at zoom 1x down to 1.5s at zoom 16x
    const visibleSeconds = 24 / Math.max(1, zoomRef.current);
    const pxPerSec = width / visibleSeconds;
    const viewStartSec = centerTime - visibleSeconds / 2;
    const viewEndSec = centerTime + visibleSeconds / 2;

    // 1. Waveform bars (viewport-culled)
    const peaks = peaksRef.current;
    const numPairs = Math.floor(peaks.length / 2);
    if (numPairs > 0) {
      const secPerPair = dur / numPairs;
      const startPair = Math.max(0, Math.floor(viewStartSec / secPerPair));
      const endPair = Math.min(numPairs - 1, Math.ceil(viewEndSec / secPerPair));
      const barWidth = Math.max(1.5, Math.min(4, pxPerSec * secPerPair * 0.85));
      const midY = height / 2;
      const ampScale = (height - 26) / 2;

      for (let p = startPair; p <= endPair; p++) {
        const t = (p + 0.5) * secPerPair;
        const x = centerX + (t - centerTime) * pxPerSec;
        const minVal = peaks[p * 2];
        const maxVal = peaks[p * 2 + 1];
        const amp = Math.max(Math.abs(minVal), Math.abs(maxVal));
        const barH = Math.max(2, amp * ampScale * 2);

        ctx.fillStyle =
          t < centerTime ? 'rgba(243, 139, 168, 0.82)' : 'rgba(137, 180, 250, 0.65)';
        ctx.fillRect(x - barWidth / 2, midY - barH / 2, barWidth, barH);
      }
    }

    // 2. Beat ticks & downbeats (viewport-culled)
    const { beats, downbeats } = gridDataRef.current;
    const downbeatSet = new Set(downbeats.map((d) => Math.round(d * 1000)));
    let barNum = 1;
    for (let i = 0; i < beats.length; i++) {
      const t = beats[i];
      const isDownbeat = downbeatSet.has(Math.round(t * 1000));
      if (t >= viewStartSec - 0.25 && t <= viewEndSec + 0.25) {
        const x = centerX + (t - centerTime) * pxPerSec;
        if (isDownbeat) {
          ctx.strokeStyle = 'rgba(243, 139, 168, 0.9)';
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          ctx.moveTo(x, 0);
          ctx.lineTo(x, height);
          ctx.stroke();

          ctx.fillStyle = 'rgba(243, 139, 168, 0.95)';
          ctx.font = 'bold 10px monospace';
          ctx.fillText(String(barNum), x + 3, 11);
        } else {
          ctx.strokeStyle = 'rgba(148, 226, 213, 0.32)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x, 14);
          ctx.lineTo(x, height);
          ctx.stroke();
        }
      }
      if (isDownbeat) barNum++;
    }

    // 3. Hot Cue flags
    for (const cue of cuesRef.current) {
      const t = cue.positionMs / 1000;
      if (t < viewStartSec - 0.5 || t > viewEndSec + 0.5) continue;
      const x = centerX + (t - centerTime) * pxPerSec;
      ctx.strokeStyle = rgbToCss(cue.colorRgb, 0.95);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();

      ctx.fillStyle = rgbToCss(cue.colorRgb, 0.95);
      ctx.fillRect(x, height - 17, 16, 15);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 10px monospace';
      ctx.fillText(String(cue.index + 1), x + 4.5, height - 6);
    }

    // 4. Static center playhead needle
    ctx.strokeStyle = '#f5e0dc';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(centerX, 0);
    ctx.lineTo(centerX, height);
    ctx.stroke();

    ctx.fillStyle = '#f5e0dc';
    ctx.beginPath();
    ctx.moveTo(centerX - 5, 0);
    ctx.lineTo(centerX + 5, 0);
    ctx.lineTo(centerX, 7);
    ctx.closePath();
    ctx.fill();
  }, []);

  // Event-driven 60fps loop: runs ONLY when Cue is active and playing or scrubbing
  useEffect(() => {
    if (!isActive) return;
    drawDeck();
    if (!isPlaying && !isDragging) return;
    const tick = () => {
      drawDeck();
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [drawDeck, isActive, isPlaying, isDragging]);

  // Redraw once when paused/idle parameters or window size change
  useEffect(() => {
    if (!isActive) return;
    drawDeck();
  }, [drawDeck, isActive, zoom, bpm, anchorSec, cues, selectedPath, durationSec, currentTimeSec]);

  useEffect(() => {
    if (!isActive) return;
    const onResize = () => drawDeck();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [drawDeck, isActive]);

  // Load selected track peaks + Rust analysis + <audio> assetProtocol stream
  useEffect(() => {
    if (!selectedPath) {
      if (audioElRef.current) {
        audioElRef.current.pause();
        audioElRef.current.src = '';
        audioElRef.current = null;
      }
      peaksRef.current = [];
      playheadRef.current = 0;
      setIsPlaying(false);
      setCurrentTimeSec(0);
      setDurationSec(0);
      return;
    }

    const gen = ++loadGenRef.current;
    let cancelled = false;
    let attachedAudio: HTMLAudioElement | null = null;

    const cleanup = () => {
      cancelled = true;
      if (attachedAudio) {
        attachedAudio.pause();
        attachedAudio.src = '';
      }
      if (audioElRef.current === attachedAudio) {
        audioElRef.current = null;
      }
      setIsPlaying(false);
    };

    const loadTrack = async () => {
      setIsLoadingTrack(true);
      setCurrentTimeSec(0);
      playheadRef.current = 0;

      try {
        let cached = cacheRef.current.get(selectedPath);
        if (!cached) {
          const loaded = await invoke<CueTrackLoadDto>('load_cue_track_data', {
            path: selectedPath,
            targetPeaks: 2400,
          });
          if (cancelled || gen !== loadGenRef.current) return;

          const firstDownbeat = loaded.downbeats[0] ?? loaded.beats[0] ?? 0;
          const detectedBpm = loaded.bpm > 0 ? loaded.bpm : 120;
          const loadedCues: HotCue[] = loaded.cues.map((c) => ({
            index: c.index,
            positionMs: c.position_ms,
            colorRgb: c.color_rgb,
            label: c.label,
          }));

          cached = {
            peaks: loaded.peaks,
            duration: loaded.duration_seconds,
            bpm: detectedBpm,
            autoBpm: detectedBpm,
            key: loaded.key ?? null,
            camelot: loaded.camelot ?? null,
            anchorSec: firstDownbeat,
            autoAnchorSec: firstDownbeat,
            cues: loadedCues,
          };
          if (cacheRef.current.size >= 15) {
            const oldestKey = cacheRef.current.keys().next().value;
            if (oldestKey) cacheRef.current.delete(oldestKey);
          }
          cacheRef.current.set(selectedPath, cached);
        }

        if (cancelled || gen !== loadGenRef.current) return;

        peaksRef.current = cached.peaks;
        setDurationSec(cached.duration);
        setBpm(cached.bpm);
        setAutoBpm(cached.autoBpm);
        setAnchorSec(cached.anchorSec);
        setAutoAnchorSec(cached.autoAnchorSec);
        setKeyName(cached.key);
        setCamelot(cached.camelot);
        setCues(cached.cues);

        const audioEl = new Audio(convertFileSrc(selectedPath));
        audioEl.preload = 'auto';
        attachedAudio = audioEl;
        audioElRef.current = audioEl;

        audioEl.addEventListener('play', () => setIsPlaying(true));
        audioEl.addEventListener('pause', () => setIsPlaying(false));
        audioEl.addEventListener('ended', () => setIsPlaying(false));
        audioEl.addEventListener('timeupdate', () => {
          if (!dragStateRef.current.active) {
            playheadRef.current = audioEl.currentTime;
            setCurrentTimeSec(audioEl.currentTime);
          }
        });
      } catch (err) {
        if (!cancelled) {
          showToast('Could not load track in Cue.', 'error', String(err));
        }
      } finally {
        if (!cancelled && gen === loadGenRef.current) {
          setIsLoadingTrack(false);
        }
      }
    };

    void loadTrack();
    return cleanup;
  }, [selectedPath]);

  const togglePlayPause = useCallback(() => {
    const audio = audioElRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play().catch((err) => showToast('Playback failed.', 'error', String(err)));
    } else {
      audio.pause();
    }
  }, []);

  const stopPlayback = useCallback(() => {
    const audio = audioElRef.current;
    if (!audio) return;
    audio.pause();
    audio.currentTime = 0;
    playheadRef.current = 0;
    setCurrentTimeSec(0);
  }, []);

  const handleBrowseFiles = async () => {
    const selected = await open({
      multiple: true,
      filters: [{ name: 'Audio Files', extensions: AUDIO_EXTENSIONS }],
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    for (const p of paths) {
      const title = p.split(/[/\\]/).pop()?.replace(/\.[^/.]+$/, '') || 'Audio Track';
      addSessionCueTrack({ path: p, title, source: 'local' });
    }
    if (paths[0]) setSelectedPath(paths[0]);
  };

  const handleCuePadAction = useCallback(
    (padIndex: number) => {
      const audio = audioElRef.current;
      if (!audio || durationSec <= 0) return;

      const existing = cues.find((c) => c.index === padIndex);
      if (existing) {
        const targetSec = Math.min(durationSec, existing.positionMs / 1000);
        audio.currentTime = targetSec;
        playheadRef.current = targetSec;
        setCurrentTimeSec(targetSec);
        if (audio.paused) {
          void audio.play().catch(() => {});
        }
        return;
      }

      const rawTime = audio.currentTime;
      const snappedSec = quantizeTime(
        rawTime,
        bpm,
        anchorSec,
        snapDivision,
        quantizeEnabled,
        durationSec,
      );
      const newCue: HotCue = {
        index: padIndex,
        positionMs: Math.round(snappedSec * 1000),
        colorRgb: SERATO_CUE_COLORS[padIndex % SERATO_CUE_COLORS.length],
        label: `Cue ${padIndex + 1}`,
      };
      setCues((prev) => {
        const next = [...prev.filter((c) => c.index !== padIndex), newCue].sort(
          (a, b) => a.index - b.index,
        );
        if (selectedPath && cacheRef.current.has(selectedPath)) {
          cacheRef.current.get(selectedPath)!.cues = next;
        }
        return next;
      });
    },
    [anchorSec, bpm, cues, durationSec, quantizeEnabled, selectedPath, snapDivision],
  );

  // Keyboard shortcuts: Space = Play/Pause, 1..8 = Hot Cue Pad
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key >= '1' && e.key <= '8') {
        e.preventDefault();
        handleCuePadAction(parseInt(e.key, 10) - 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCuePadAction, togglePlayPause]);

  const updateGridState = (nextBpm: number, nextAnchor: number) => {
    const clampedBpm = Math.max(30, Math.min(300, Math.round(nextBpm * 10) / 10));
    const clampedAnchor = Math.max(0, nextAnchor);
    setBpm(clampedBpm);
    setAnchorSec(clampedAnchor);
    if (selectedPath && cacheRef.current.has(selectedPath)) {
      const cached = cacheRef.current.get(selectedPath)!;
      cached.bpm = clampedBpm;
      cached.anchorSec = clampedAnchor;
    }
  };

  const handleSaveToFile = async () => {
    if (!selectedPath) return;
    setIsSaving(true);
    try {
      const activeTrack = sessionCueTracks.find((t) => t.path === selectedPath);
      const bridgeDir =
        autoSyncDjBridgeFiles && defaultOutputDir
          ? defaultOutputDir
          : null;
      await invoke('save_mp3_beatgrid_and_cues', {
        path: selectedPath,
        bpm,
        key: keyName,
        beats: activeGrid.beats,
        downbeats: activeGrid.downbeats,
        cues: cues.map((c) => ({
          index: c.index,
          position_ms: c.positionMs,
          color_rgb: c.colorRgb,
          label: c.label,
        })),
        bridgeDir,
        title: activeTrack?.title ?? null,
        durationSeconds: durationSec,
      });
      if (cacheRef.current.has(selectedPath)) {
        const cached = cacheRef.current.get(selectedPath)!;
        cached.bpm = bpm;
        cached.anchorSec = anchorSec;
        cached.cues = [...cues];
      }
      if (activeTrack) {
        addSessionCueTrack({
          ...activeTrack,
          bpm,
          camelot: camelot ?? activeTrack.camelot,
        });
      }
      showToast(
        bridgeDir
          ? `Saved ${bpm} BPM, ${cues.length} cue(s) to MP3 & synced DJ XML/NML.`
          : `Saved ${bpm} BPM, beatgrid & ${cues.length} cue(s) to MP3.`,
        'success',
      );
    } catch (err) {
      showToast('Failed to save cues & beatgrid.', 'error', String(err));
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportDjLibrary = async (target: 'rekordbox' | 'traktor') => {
    if (!selectedPath || !activeTrack) return;
    const defaultName = target === 'rekordbox' ? 'eltoolkit-rekordbox.xml' : 'eltoolkit-traktor.nml';
    const ext = target === 'rekordbox' ? 'xml' : 'nml';
    const baseDir = defaultOutputDir ? `${defaultOutputDir}/${defaultName}` : defaultName;

    const outputPath = await save({
      defaultPath: baseDir,
      filters: [{ name: target === 'rekordbox' ? 'Rekordbox XML' : 'Traktor NML', extensions: [ext] }],
    });
    if (!outputPath) return;

    const tracksPayload = sessionCueTracks.map((t) => {
      const cached = cacheRef.current.get(t.path);
      const isCurrent = t.path === selectedPath;
      return {
        path: t.path,
        title: t.title,
        artist: null,
        bpm: isCurrent ? bpm : (cached?.bpm ?? t.bpm ?? 120),
        key: isCurrent ? keyName : (cached?.key ?? t.camelot ?? null),
        duration_seconds: isCurrent ? durationSec : (cached?.duration ?? 0),
        first_downbeat_sec: isCurrent ? anchorSec : (cached?.anchorSec ?? 0),
        cues: (isCurrent ? cues : (cached?.cues ?? [])).map((c) => ({
          index: c.index,
          position_ms: c.positionMs,
          color_rgb: c.colorRgb,
          label: c.label,
        })),
      };
    });

    try {
      const cmd = target === 'rekordbox' ? 'export_rekordbox_xml' : 'export_traktor_nml';
      await invoke<string>(cmd, { tracks: tracksPayload, outputPath });
      showToast(
        `Exported ${tracksPayload.length} track(s) to ${target === 'rekordbox' ? 'Rekordbox XML' : 'Traktor NML'}.`,
        'success',
      );
    } catch (err) {
      showToast('DJ library export failed.', 'error', String(err));
    }
  };

  const activeTrack: SessionCueTrack | undefined = sessionCueTracks.find(
    (t) => t.path === selectedPath,
  );

  return (
    <PageLayout>
      <Panel className="flex-1 flex flex-col min-w-0 min-h-0 overflow-hidden" noPadding>
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-2.5 flex flex-col gap-2.5">
          {/* COMPACT SESSION TRACKS & DROPZONE */}
          <div className="bg-appbg border border-subtleborder rounded-xl p-2.5 flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="font-zen font-black text-xs text-ink">
                Session Tracks ({sessionCueTracks.length})
              </span>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                icon={FolderOpen}
                onClick={() => void handleBrowseFiles()}
              >
                Add Audio
              </Button>
            </div>

            {sessionCueTracks.length === 0 ? (
              <div className="border-2 border-dashed border-subtleborder rounded-lg py-4 px-3 text-center bg-panel/40">
                <p className="text-xs font-zen font-bold text-ink">
                  No audio downloaded in this session yet
                </p>
                <p className="mt-0.5 text-[10px] font-mono text-muted">
                  Download an MP3 or drag & drop audio files here.
                </p>
              </div>
            ) : (
              <div className="flex gap-1.5 overflow-x-auto custom-scrollbar pb-0.5">
                {sessionCueTracks.map((track) => {
                  const isActive = track.path === selectedPath;
                  return (
                    <div
                      key={track.path}
                      className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border shrink-0 max-w-[230px] transition-colors ${
                        isActive
                          ? 'border-oshipink bg-softpink text-ink'
                          : 'border-subtleborder bg-panel text-ink hover:border-oshipink/60'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelectedPath(track.path)}
                        className="min-w-0 flex-1 text-left"
                      >
                        <div className="text-[11px] font-bold truncate" title={track.title}>
                          {track.title}
                        </div>
                        <div className="text-[9px] font-mono text-muted truncate">
                          {track.source}
                          {track.bpm ? ` • ${Math.round(track.bpm)} BPM` : ''}
                          {track.camelot ? ` • ${track.camelot}` : ''}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => removeSessionCueTrack(track.path)}
                        className="opacity-50 hover:opacity-100 p-0.5 text-muted hover:text-ink"
                        title="Remove from session"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* ACTIVE CUE DECK */}
          {selectedPath && activeTrack && (
            <>
              <div className="bg-appbg border border-subtleborder rounded-xl p-2.5 flex flex-col gap-2">
                {/* COMPACT DECK HEADER */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex items-baseline gap-2">
                    <h2 className="font-zen font-black text-xs sm:text-sm text-ink truncate max-w-[260px]">
                      {activeTrack.title}
                    </h2>
                    <span className="text-[11px] font-mono text-muted shrink-0">
                      {formatCueTimestamp(currentTimeSec)} / {formatCueTimestamp(durationSec)}
                      {camelot ? ` • ${camelot}` : ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="px-2 py-0.5 rounded-md bg-panel border border-subtleborder font-mono text-xs font-black text-toska">
                      {bpm.toFixed(1)} BPM
                    </span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleExportDjLibrary('rekordbox')}
                      title="Export Rekordbox XML (works in Rekordbox & Algoriddim djay Pro)"
                    >
                      Rekordbox XML
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => void handleExportDjLibrary('traktor')}
                      title="Export Traktor NML (works in Traktor)"
                    >
                      Traktor NML
                    </Button>
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      icon={Save}
                      disabled={isSaving || isLoadingTrack || !selectedPath.toLowerCase().endsWith('.mp3')}
                      onClick={() => void handleSaveToFile()}
                      title="Embed TBPM, TKEY, Serato BeatGrid & Markers into MP3"
                    >
                      {isSaving ? 'Saving...' : 'Save MP3'}
                    </Button>
                  </div>
                </div>

                {/* STATIC PLAYHEAD + SCROLLING WAVEFORM CANVAS */}
                <div className="relative w-full h-[112px] rounded-lg border border-subtleborder bg-panel overflow-hidden select-none">
                  {isLoadingTrack && (
                    <div className="absolute inset-0 z-20 flex items-center justify-center bg-panel/80 font-mono text-xs font-bold text-ink">
                      Analyzing waveform & beatgrid...
                    </div>
                  )}
                  <canvas
                    ref={deckCanvasRef}
                    onPointerDown={(e) => {
                      const audio = audioElRef.current;
                      if (!audio || durationSec <= 0) return;
                      e.currentTarget.setPointerCapture(e.pointerId);
                      setIsDragging(true);
                      dragStateRef.current = {
                        active: true,
                        startX: e.clientX,
                        startTime: audio.currentTime,
                      };
                    }}
                    onPointerMove={(e) => {
                      if (!dragStateRef.current.active || !deckCanvasRef.current || durationSec <= 0) {
                        return;
                      }
                      const width = deckCanvasRef.current.getBoundingClientRect().width;
                      if (width <= 0) return;
                      const visibleSeconds = 24 / Math.max(1, zoomRef.current);
                      const pxPerSec = width / visibleSeconds;
                      const dx = e.clientX - dragStateRef.current.startX;
                      const nextTime = Math.max(
                        0,
                        Math.min(durationSec, dragStateRef.current.startTime - dx / pxPerSec),
                      );
                      playheadRef.current = nextTime;
                      setCurrentTimeSec(nextTime);
                      if (audioElRef.current) {
                        audioElRef.current.currentTime = nextTime;
                      }
                    }}
                    onPointerUp={(e) => {
                      if (dragStateRef.current.active) {
                        dragStateRef.current.active = false;
                        setIsDragging(false);
                        e.currentTarget.releasePointerCapture(e.pointerId);
                      }
                    }}
                    className="w-full h-full cursor-grab active:cursor-grabbing block"
                  />
                </div>

                {/* TRANSPORT + ZOOM */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      icon={isPlaying ? Pause : Play}
                      onClick={togglePlayPause}
                    >
                      {isPlaying ? 'Pause' : 'Play'}
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={Square}
                      onClick={stopPlayback}
                    >
                      Stop
                    </Button>
                    <span className="text-[10px] font-mono text-muted hidden md:inline">
                      Drag waveform to scrub • Space: Play/Pause • 1–8: Cue
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="text-[10px] font-mono font-bold text-muted">
                      Zoom {zoom}x
                    </span>
                    <input
                      type="range"
                      min={1}
                      max={16}
                      step={1}
                      value={zoom}
                      onChange={(e) => setZoom(Number(e.target.value))}
                      className="w-24 accent-oshipink"
                    />
                  </div>
                </div>
              </div>

              {/* BEATGRID + QUANTIZE (TEXT-ONLY CONTROLS) */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5">
                <div className="lg:col-span-7 bg-appbg border border-subtleborder rounded-xl p-2.5 flex flex-wrap items-center gap-1.5">
                  <span className="font-zen font-black text-[11px] text-ink mr-1">Beatgrid</span>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => updateGridState(bpm, currentTimeSec)}
                  >
                    Set Downbeat
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => updateGridState(bpm, anchorSec - 0.01)}>
                    -10ms
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => updateGridState(bpm, anchorSec - 0.001)}>
                    -1ms
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => updateGridState(bpm, anchorSec + 0.001)}>
                    +1ms
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => updateGridState(bpm, anchorSec + 0.01)}>
                    +10ms
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => updateGridState(bpm - 0.1, anchorSec)}>
                    -0.1
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => updateGridState(bpm + 0.1, anchorSec)}>
                    +0.1
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => updateGridState(bpm / 2, anchorSec)}>
                    ÷2
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => updateGridState(bpm * 2, anchorSec)}>
                    ×2
                  </Button>
                  <Button type="button" variant="secondary" size="sm" onClick={() => updateGridState(autoBpm, autoAnchorSec)}>
                    Reset
                  </Button>
                </div>

                <div className="lg:col-span-5 bg-appbg border border-subtleborder rounded-xl p-2.5 flex flex-wrap items-center justify-between gap-1.5">
                  <button
                    type="button"
                    onClick={() => setQuantizeEnabled((v) => !v)}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-mono font-black transition-colors ${
                      quantizeEnabled
                        ? 'border-toska bg-toska/20 text-toska'
                        : 'border-subtleborder bg-panel text-muted'
                    }`}
                  >
                    {quantizeEnabled ? 'Quantize ON' : 'Quantize OFF'}
                  </button>
                  <div className="flex items-center gap-1">
                    {([1, 2, 4] as SnapDivision[]).map((div) => (
                      <button
                        key={div}
                        type="button"
                        disabled={!quantizeEnabled}
                        onClick={() => setSnapDivision(div)}
                        className={`px-2 py-1 rounded-lg border text-[11px] font-mono font-bold transition-colors disabled:opacity-40 ${
                          snapDivision === div
                            ? 'border-oshipink bg-softpink text-ink'
                            : 'border-subtleborder bg-panel text-muted hover:text-ink'
                        }`}
                      >
                        1/{div}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* COMPACT 4x2 HOT CUE PADS */}
              <div className="bg-appbg border border-subtleborder rounded-xl p-2.5 flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-zen font-black text-[11px] text-ink">Hot Cues (1–8)</span>
                  {cues.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCues([]);
                        if (selectedPath && cacheRef.current.has(selectedPath)) {
                          cacheRef.current.get(selectedPath)!.cues = [];
                        }
                      }}
                      className="text-[10px] font-mono text-muted hover:text-ink underline"
                    >
                      Clear All
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                  {Array.from({ length: 8 }, (_, padIndex) => {
                    const cue = cues.find((c) => c.index === padIndex);
                    const padColor = SERATO_CUE_COLORS[padIndex];
                    return (
                      <div
                        key={padIndex}
                        className="rounded-lg border border-subtleborder bg-panel px-2 py-1.5 flex items-center gap-2"
                        style={
                          cue
                            ? {
                                borderColor: rgbToCss(cue.colorRgb, 0.75),
                                backgroundColor: rgbToCss(cue.colorRgb, 0.12),
                              }
                            : undefined
                        }
                      >
                        <button
                          type="button"
                          onClick={() => handleCuePadAction(padIndex)}
                          className="w-5 h-5 rounded flex items-center justify-center text-[10px] font-mono font-black text-white shrink-0"
                          style={{ backgroundColor: rgbToCss(cue?.colorRgb ?? padColor, 0.9) }}
                          title={cue ? `Jump to ${cue.label}` : `Set Cue ${padIndex + 1}`}
                        >
                          {padIndex + 1}
                        </button>

                        <div className="min-w-0 flex-1">
                          {cue && editingCueIdx === padIndex ? (
                            <form
                              onSubmit={(e) => {
                                e.preventDefault();
                                const trimmed = editingLabel.trim() || `Cue ${padIndex + 1}`;
                                setCues((prev) =>
                                  prev.map((c) =>
                                    c.index === padIndex ? { ...c, label: trimmed } : c,
                                  ),
                                );
                                setEditingCueIdx(null);
                              }}
                            >
                              <input
                                type="text"
                                value={editingLabel}
                                onChange={(e) => setEditingLabel(e.target.value)}
                                onBlur={() => setEditingCueIdx(null)}
                                autoFocus
                                maxLength={24}
                                className="w-full px-1 py-0.5 rounded bg-appbg border border-subtleborder text-[10px] font-mono text-ink"
                              />
                            </form>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleCuePadAction(padIndex)}
                              className="w-full text-left block min-w-0"
                            >
                              <div className="text-[11px] font-bold text-ink truncate">
                                {cue ? cue.label : `Cue ${padIndex + 1}`}
                              </div>
                              <div className="text-[9px] font-mono text-muted truncate">
                                {cue ? formatCueTimestamp(cue.positionMs / 1000) : 'Empty'}
                              </div>
                            </button>
                          )}
                        </div>

                        {cue && (
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCueIdx(padIndex);
                                setEditingLabel(cue.label);
                              }}
                              className="text-[9px] font-mono text-muted hover:text-ink"
                              title="Rename cue"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setCues((prev) => {
                                  const next = prev.filter((c) => c.index !== padIndex);
                                  if (selectedPath && cacheRef.current.has(selectedPath)) {
                                    cacheRef.current.get(selectedPath)!.cues = next;
                                  }
                                  return next;
                                });
                              }}
                              className="text-muted hover:text-ink"
                              title={`Clear Cue ${padIndex + 1}`}
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
        </div>
      </Panel>
    </PageLayout>
  );
}
