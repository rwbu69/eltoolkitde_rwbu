import { invoke } from '@tauri-apps/api/core';
import { Command } from '@tauri-apps/plugin-shell';
import { exists, remove, rename } from '@tauri-apps/plugin-fs';
import { joinPath } from '../utils/path';
import { dispatchDebug, dispatchLog } from '../utils/toolkitEvents';
import { YtDlpService } from './ytdlp';
import { parseFfmpegDurationSeconds, parseFfmpegTimeSeconds } from './ffmpeg';
import { formatBeatGridBadge, maybeEmbedMp3BeatGrid } from './beatgrid';
import { useAppStore } from '../store/useAppStore';

export interface AnimeThemeVideo {
  basename: string;
  resolution?: number;
  nc: boolean;
  subbed: boolean;
  link: string;
  audio_link?: string;
}

export interface AnimeShowMeta {
  cover_url?: string;
  season?: string;
  season_year?: number;
  format?: string;
  episodes?: number;
  average_score?: number;
  genres: string[];
  studio?: string;
  synopsis?: string;
}

export interface AudioAnalysisResult {
  bpm: number;
  confidence: string;
  candidates: number[];
  key: string;
  camelot: string;
}

export interface AnimeThemeEntry {
  version?: number;
  episodes?: string;
  videos: AnimeThemeVideo[];
}

export interface AnimeThemeItem {
  theme_type: string;
  sequence?: number;
  slug: string;
  song_title?: string;
  artists: string[];
  entries: AnimeThemeEntry[];
}

export interface AnimeThemeAnime {
  slug: string;
  title: string;
  english_title?: string;
  year?: number;
  cover_url?: string;
  meta?: AnimeShowMeta;
  themes: AnimeThemeItem[];
}

export interface AnimeThemeSuggestion {
  slug: string;
  title: string;
  english_title?: string;
  year?: number;
}

export type AnimeThemeOutputFormat = 'h264' | 'hevc' | 'mp3' | 'webm';

export function sanitizeAnimeFilenamePart(value: string): string {
  const withoutControls = Array.from(value, (ch) => (ch.charCodeAt(0) < 32 ? ' ' : ch)).join('');
  return withoutControls
    .replace(/[<>:"/\\|?*]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
}

export function buildAnimeThemeFilename(params: {
  showTitle: string;
  themeSlug: string;
  version?: number;
  resolution?: number;
  nc?: boolean;
  format: AnimeThemeOutputFormat;
}): string {
  const show = sanitizeAnimeFilenamePart(params.showTitle) || 'Anime';
  const theme = sanitizeAnimeFilenamePart(params.themeSlug) || 'Theme';
  const versionSuffix = params.version && params.version > 1 ? ` v${params.version}` : '';
  const tags: string[] = [];
  if (params.resolution) tags.push(`${params.resolution}p`);
  if (params.nc) tags.push('NC');
  const tagSuffix = tags.length > 0 ? ` (${tags.join(' ')})` : '';
  const ext = params.format === 'webm' ? 'webm' : params.format === 'mp3' ? 'mp3' : 'mp4';

  return `${show} - ${theme}${versionSuffix}${tagSuffix}.${ext}`;
}

export function formatPremieredLabel(season?: string, year?: number): string {
  if (!season && !year) return '—';
  if (!season) return String(year);
  const prettySeason = season.charAt(0).toUpperCase() + season.slice(1).toLowerCase();
  return year ? `${prettySeason} ${year}` : prettySeason;
}

export function formatSongPostDescription(params: {
  songTitle?: string;
  artists?: string[];
  bpm?: number;
  camelot?: string;
  showTitle: string;
  genres?: string[];
  studio?: string;
  season?: string;
  year?: number;
  synopsis?: string;
}): string {
  const artistLine = params.artists && params.artists.length > 0 ? params.artists.join('、') : '—';
  const genreLine = params.genres && params.genres.length > 0 ? params.genres.join(', ') : '—';
  const premiered = formatPremieredLabel(params.season, params.year);
  const bpmLine = params.bpm ? String(Math.round(params.bpm)) : '—';
  const camelotLine = params.camelot || '—';

  return [
    '【SONG INFO】',
    '～title',
    params.songTitle || '—',
    '～artist',
    artistLine,
    '～bpm',
    bpmLine,
    '～camelot',
    camelotLine,
    '',
    '【SOURCE INFO】',
    '～title',
    params.showTitle,
    '～genre',
    genreLine,
    '～studio',
    params.studio || '—',
    '～premiered',
    premiered,
    '～synopsis',
    '',
    params.synopsis || '—',
  ].join('\n');
}

export class AnimeThemesService {
  private static suggestCache = new Map<string, AnimeThemeSuggestion[]>();

  static async suggest(query: string): Promise<AnimeThemeSuggestion[]> {
    const key = query.trim().toLowerCase();
    if (key.length < 2) return [];
    const cached = this.suggestCache.get(key);
    if (cached) return cached;

    const results = await invoke<AnimeThemeSuggestion[]>('animethemes_suggest', { query: query.trim() });
    if (this.suggestCache.size > 50) {
      const firstKey = this.suggestCache.keys().next().value;
      if (firstKey) this.suggestCache.delete(firstKey);
    }
    this.suggestCache.set(key, results);
    dispatchDebug('animethemes', `Suggest "${key}" -> ${results.length} hits`);
    return results;
  }

  static async search(query: string): Promise<AnimeThemeAnime[]> {
    const started = performance.now();
    dispatchDebug('animethemes', 'Searching GraphQL API', { query });
    try {
      const results = await invoke<AnimeThemeAnime[]>('animethemes_search', { query });
      dispatchDebug('animethemes', `Search returned ${results.length} anime`, {
        ms: Math.round(performance.now() - started),
      });
      return results;
    } catch (err) {
      dispatchDebug('animethemes', 'Search failed', String(err));
      throw err;
    }
  }

  static fetchCovers(items: { slug: string; title: string }[]): Promise<Record<string, AnimeShowMeta>> {
    if (items.length === 0) return Promise.resolve({});
    return invoke<Record<string, AnimeShowMeta>>('animethemes_fetch_covers', { items });
  }

  static analyzeTheme(audioUrl: string): Promise<AudioAnalysisResult> {
    return invoke<AudioAnalysisResult>('animethemes_analyze_theme', { audioUrl });
  }

  static downloadRaw(url: string, destPath: string): Promise<string> {
    return invoke<string>('animethemes_download', { url, destPath });
  }

  static async downloadAndConvert(options: {
    url: string;
    audioUrl?: string;
    outputDir: string;
    fileName: string;
    format: AnimeThemeOutputFormat;
    audioBitrate?: string;
    metadata?: {
      songTitle?: string;
      artists?: string[];
      showTitle?: string;
      year?: number;
      bpm?: number;
      key?: string;
    };
    onStatus?: (label: string) => void;
  }): Promise<string> {
    const { url, audioUrl, outputDir, fileName, format, audioBitrate = '320k', metadata, onStatus } = options;
    const finalPath = joinPath(outputDir, fileName);

    if (await exists(finalPath)) {
      onStatus?.('Already exists');
      return finalPath;
    }

    if (format === 'webm') {
      onStatus?.('Downloading WebM...');
      await this.downloadRaw(url, finalPath);
      onStatus?.('Saved');
      return finalPath;
    }

    const sourceUrl = format === 'mp3' && audioUrl ? audioUrl : url;
    const tempSource = `${finalPath}.source.${format === 'mp3' && audioUrl ? 'ogg' : 'webm'}`;
    const tempOut = `${finalPath}.part.${format === 'mp3' ? 'mp3' : 'mp4'}`;

    const metadataArgs: string[] = [];
    if (metadata?.songTitle) metadataArgs.push('-metadata', `title=${metadata.songTitle}`);
    if (metadata?.artists && metadata.artists.length > 0) {
      metadataArgs.push('-metadata', `artist=${metadata.artists.join(', ')}`);
    }
    if (metadata?.showTitle) metadataArgs.push('-metadata', `album=${metadata.showTitle}`);
    if (metadata?.year) metadataArgs.push('-metadata', `date=${metadata.year}`);
    if (metadata?.bpm) metadataArgs.push('-metadata', `bpm=${Math.round(metadata.bpm)}`);
    if (metadata?.key) metadataArgs.push('-metadata', `initial_key=${metadata.key}`);

    try {
      onStatus?.(format === 'mp3' ? 'Downloading audio...' : 'Downloading WebM...');
      await this.downloadRaw(sourceUrl, tempSource);

      let durationSec = 0;

      if (format === 'mp3') {
        onStatus?.(`Converting MP3 (${audioBitrate})...`);
        const args = [
          '-hide_banner',
          '-y',
          '-i', tempSource,
          '-vn',
          '-codec:a', 'libmp3lame',
          '-b:a', audioBitrate,
          ...metadataArgs,
          tempOut,
        ];
        const cmd = Command.sidecar('ffmpeg', args);
        cmd.stderr.on('data', (line: string) => {
          if (durationSec <= 0) {
            const parsed = parseFfmpegDurationSeconds(line);
            if (parsed) durationSec = parsed;
          }
          const cur = parseFfmpegTimeSeconds(line);
          if (cur !== null && durationSec > 0) {
            const pct = Math.min(99, Math.round((cur / durationSec) * 100));
            onStatus?.(`Converting MP3 ${pct}%`);
          }
        });
        const res = await cmd.execute();
        if (res.code !== 0 || !(await exists(tempOut))) {
          throw new Error(`FFmpeg failed to convert ${fileName} to MP3.`);
        }
        await rename(tempOut, finalPath);
        dispatchLog(`[animethemes] Converted ${fileName} to MP3 (${audioBitrate})`);
        const embedMode = useAppStore.getState().settings.autoEmbedBpmGrid;
        let gridRes = null;
        if (embedMode !== 'off') {
          onStatus?.('Embedding BPM & Beat Grid...');
          gridRes = await maybeEmbedMp3BeatGrid(finalPath, embedMode, { isKnownSong: true });
        }
        useAppStore.getState().addSessionCueTrack({
          path: finalPath,
          title: metadata?.songTitle || fileName.replace(/\.mp3$/i, ''),
          source: 'animethemes',
          bpm: gridRes?.bpm ?? metadata?.bpm,
          camelot: gridRes?.camelot ?? metadata?.key,
        });
        onStatus?.(gridRes ? `Saved (${formatBeatGridBadge(gridRes)})` : 'Saved');
        return finalPath;
      }

      const available = await YtDlpService.getAvailableEncoders();
      const candidates = YtDlpService.buildEncoderCandidates(format, available);
      dispatchDebug('animethemes', 'Transcode plan', {
        fileName,
        format,
        durationSec,
        candidates: candidates.map((c) => c.encoder),
      });

      let converted = false;
      for (const candidate of candidates) {
        onStatus?.(`Converting ${format.toUpperCase()} (${candidate.encoder})...`);
        const useHwDecode = candidate.encoder !== 'libx264' && candidate.encoder !== 'libx265';
        const args = [
          '-hide_banner',
          '-y',
          ...(useHwDecode ? ['-hwaccel', 'auto'] : []),
          '-i', tempSource,
          '-map', '0:v:0',
          ...candidate.args,
          '-pix_fmt:v:0', 'yuv420p',
          '-movflags', '+faststart',
          ...(format === 'hevc' ? ['-tag:v:0', 'hvc1'] : []),
          '-map', '0:a?',
          '-c:a', 'aac',
          '-b:a', '192k',
          ...metadataArgs,
          tempOut,
        ];

        const cmd = Command.sidecar('ffmpeg', args);
        cmd.stderr.on('data', (line: string) => {
          if (durationSec <= 0) {
            const parsed = parseFfmpegDurationSeconds(line);
            if (parsed) durationSec = parsed;
          }
          const cur = parseFfmpegTimeSeconds(line);
          if (cur !== null && durationSec > 0) {
            const pct = Math.min(99, Math.round((cur / durationSec) * 100));
            onStatus?.(`Converting ${format.toUpperCase()} ${pct}%`);
          }
        });

        const res = await cmd.execute();
        if (res.code === 0 && (await exists(tempOut))) {
          await rename(tempOut, finalPath);
          dispatchLog(`[animethemes] Converted ${fileName} with ${candidate.encoder}`);
          converted = true;
          break;
        }

        if (await exists(tempOut)) await remove(tempOut).catch(() => {});
        if (candidate.encoder !== 'libx264' && candidate.encoder !== 'libx265') {
          YtDlpService.failedEncoders.add(candidate.encoder);
        }
      }

      if (!converted) {
        throw new Error(`FFmpeg failed to convert ${fileName} to ${format.toUpperCase()}.`);
      }

      onStatus?.('Saved');
      return finalPath;
    } finally {
      if (await exists(tempSource)) await remove(tempSource).catch(() => {});
      if (await exists(tempOut)) await remove(tempOut).catch(() => {});
    }
  }
}
