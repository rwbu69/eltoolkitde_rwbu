import { describe, expect, it } from 'vitest';
import {
  buildAnimeThemeFilename,
  formatSongPostDescription,
  sanitizeAnimeFilenamePart,
} from './animethemes';

describe('animethemes filename helpers', () => {
  it('sanitizes invalid filesystem characters cleanly', () => {
    expect(sanitizeAnimeFilenamePart('Re:Zero / Starting: Life?*')).toBe('Re Zero Starting Life');
  });

  it('formats show title, theme slug, version, resolution, and NC tag', () => {
    expect(
      buildAnimeThemeFilename({
        showTitle: 'Bocchi the Rock!',
        themeSlug: 'OP1',
        resolution: 1080,
        nc: true,
        format: 'h264',
      })
    ).toBe('Bocchi the Rock! - OP1 (1080p NC).mp4');

    expect(
      buildAnimeThemeFilename({
        showTitle: 'Frieren: Beyond Journey\'s End',
        themeSlug: 'ED2',
        version: 2,
        resolution: 720,
        nc: false,
        format: 'webm',
      })
    ).toBe("Frieren Beyond Journey's End - ED2 v2 (720p).webm");
  });

  it('formats the song and source description block cleanly', () => {
    const text = formatSongPostDescription({
      songTitle: 'More One Night',
      artists: ['Chito', 'Yuuri'],
      bpm: 123.4,
      camelot: '8B',
      showTitle: 'Shoujo Shuumatsu Ryokou',
      genres: ['Comedy', 'Adventure'],
      studio: 'White Fox',
      season: 'FALL',
      year: 2017,
      synopsis: 'Two girls explore the wastelands.',
    });
    expect(text).toContain('【SONG INFO】');
    expect(text).toContain('～bpm\n123');
    expect(text).toContain('～camelot\n8B');
    expect(text).toContain('～premiered\nFall 2017');
    expect(text).toContain('Two girls explore the wastelands.');
  });
});
