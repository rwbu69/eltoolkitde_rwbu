import { describe, expect, it } from 'vitest';
import { formatCueTimestamp, generateBeatGrid, quantizeTime } from './cueGrid';

describe('cueGrid utilities', () => {
  it('generates beat and downbeat timestamps around an anchor', () => {
    // 120 BPM = 0.5s per beat, 2.0s per bar
    const { beats, downbeats } = generateBeatGrid(120, 0.25, 4.5);
    expect(beats[0]).toBeCloseTo(0.25, 4);
    expect(beats[1]).toBeCloseTo(0.75, 4);
    expect(downbeats[0]).toBeCloseTo(0.25, 4);
    expect(downbeats[1]).toBeCloseTo(2.25, 4);
    expect(downbeats[2]).toBeCloseTo(4.25, 4);
  });

  it('snaps timestamps to 1/1, 1/2, and 1/4 beat when quantize is enabled', () => {
    // 120 BPM -> beat = 0.5s, 1/2 = 0.25s, 1/4 = 0.125s
    expect(quantizeTime(1.18, 120, 0, 1, true)).toBeCloseTo(1.0, 4);
    expect(quantizeTime(1.18, 120, 0, 2, true)).toBeCloseTo(1.25, 4);
    expect(quantizeTime(1.14, 120, 0, 4, true)).toBeCloseTo(1.125, 4);
  });

  it('returns exact time when quantize is disabled', () => {
    expect(quantizeTime(1.183, 120, 0, 1, false)).toBeCloseTo(1.183, 4);
  });

  it('formats MM:SS.mmm timestamps cleanly', () => {
    expect(formatCueTimestamp(65.234)).toBe('01:05.234');
  });
});
