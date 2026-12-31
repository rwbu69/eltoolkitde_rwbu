export type SnapDivision = 1 | 2 | 4;

export interface HotCue {
  index: number; // 0..7
  positionMs: number;
  colorRgb: [number, number, number];
  label: string;
}

export const SERATO_CUE_COLORS: [number, number, number][] = [
  [204, 0, 0],     // 1: Red
  [204, 102, 0],   // 2: Orange
  [204, 204, 0],   // 3: Yellow
  [0, 204, 68],    // 4: Green
  [0, 204, 204],   // 5: Cyan
  [0, 102, 255],   // 6: Blue
  [153, 51, 255],  // 7: Purple
  [255, 51, 153],  // 8: Pink
];

export function rgbToCss(rgb: [number, number, number], alpha = 1): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

/**
 * Generates uniform beat and downbeat timestamps (in seconds) across [0, durationSec]
 * anchored so `anchorSec` is beat 1 of a bar.
 */
export function generateBeatGrid(
  bpm: number,
  anchorSec: number,
  durationSec: number,
): { beats: number[]; downbeats: number[] } {
  if (!Number.isFinite(bpm) || bpm <= 0 || !Number.isFinite(durationSec) || durationSec <= 0) {
    return { beats: [], downbeats: [] };
  }
  const dt = 60 / bpm;
  const minBeatIdx = Math.ceil(-anchorSec / dt);
  const maxBeatIdx = Math.floor((durationSec - anchorSec) / dt);

  const beats: number[] = [];
  const downbeats: number[] = [];

  for (let i = minBeatIdx; i <= maxBeatIdx; i++) {
    const t = anchorSec + i * dt;
    if (t < -1e-6 || t > durationSec + 1e-6) continue;
    const clamped = Math.max(0, t);
    beats.push(clamped);
    if (((i % 4) + 4) % 4 === 0) {
      downbeats.push(clamped);
    }
  }

  return { beats, downbeats };
}

/**
 * Snaps `timeSec` to the nearest beat or sub-beat grid point when `enabled` is true.
 */
export function quantizeTime(
  timeSec: number,
  bpm: number,
  anchorSec: number,
  snap: SnapDivision,
  enabled: boolean,
  durationSec?: number,
): number {
  const safeTime = Math.max(0, timeSec);
  if (!enabled || !Number.isFinite(bpm) || bpm <= 0) {
    return durationSec !== undefined ? Math.min(safeTime, durationSec) : safeTime;
  }
  const step = 60 / bpm / snap;
  const snapped = anchorSec + Math.round((safeTime - anchorSec) / step) * step;
  const nonNegative = Math.max(0, snapped);
  return durationSec !== undefined ? Math.min(nonNegative, durationSec) : nonNegative;
}

export function formatCueTimestamp(seconds: number): string {
  const totalMs = Math.round(Math.max(0, seconds) * 1000);
  const mins = Math.floor(totalMs / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}
