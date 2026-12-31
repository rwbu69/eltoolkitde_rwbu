import { invoke } from '@tauri-apps/api/core';

export type AutoEmbedBpmGridMode = 'off' | 'songs-only' | 'all';

export interface BeatGridEmbedResult {
  embedded: boolean;
  bpm?: number | null;
  key?: string | null;
  camelot?: string | null;
  grid_type?: 'rigid' | 'adaptive' | string | null;
  markers: number;
  reason?: string | null;
}

export function formatBeatGridBadge(res: BeatGridEmbedResult): string {
  if (!res.embedded) {
    return res.reason ? `BPM skipped (${res.reason})` : 'BPM skipped';
  }
  const bpmText = res.bpm ? `${Math.round(res.bpm)} BPM` : 'BPM';
  const keyPart = res.camelot ? ` • ${res.camelot}` : res.key ? ` • ${res.key}` : '';
  const gridPart =
    res.grid_type === 'adaptive'
      ? ` • Adaptive (${res.markers})`
      : ' • Rigid';
  return `${bpmText}${keyPart}${gridPart}`;
}

function dispatchLog(message: string) {
  window.dispatchEvent(new CustomEvent('toolkit-log', { detail: message }));
}

export async function maybeEmbedMp3BeatGrid(
  path: string,
  mode: AutoEmbedBpmGridMode,
  meta?: { durationSeconds?: number; isKnownSong?: boolean },
): Promise<BeatGridEmbedResult | null> {
  if (mode === 'off' || !path.toLowerCase().endsWith('.mp3')) {
    return null;
  }

  if (mode === 'songs-only' && !meta?.isKnownSong && typeof meta?.durationSeconds === 'number' && meta.durationSeconds > 0) {
    if (meta.durationSeconds < 25 || meta.durationSeconds > 900) {
      const reason = `Skipped non-song duration (${Math.round(meta.durationSeconds)}s)`;
      dispatchLog(`[bpm-embed] ${reason}: ${path}`);
      return { embedded: false, markers: 0, reason };
    }
  }

  try {
    const res = await invoke<BeatGridEmbedResult>('analyze_and_embed_mp3_grid', {
      path,
      mode,
    });
    if (res.embedded) {
      dispatchLog(
        `[bpm-embed] Embedded ${res.bpm ?? '?'} BPM` +
          (res.camelot ? ` (${res.camelot})` : '') +
          `, ${res.grid_type ?? 'rigid'} grid (${res.markers} marker${res.markers === 1 ? '' : 's'}) -> ${path}`,
      );
    } else if (res.reason) {
      dispatchLog(`[bpm-embed] ${res.reason}: ${path}`);
    }
    return res;
  } catch (err) {
    dispatchLog(`[bpm-embed WARN] Could not embed BPM/grid for ${path}: ${String(err)}`);
    return null;
  }
}
