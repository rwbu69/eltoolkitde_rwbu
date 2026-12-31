import { invoke } from '@tauri-apps/api/core';
import { maybeEmbedMp3BeatGrid, type BeatGridEmbedResult } from './beatgrid';
import { useAppStore } from '../store/useAppStore';

export interface KhinsiderCategory {
  name: string;
  url: string;
}

export interface KhinsiderAlbum {
  title: string;
  url: string;
  cover_url?: string;
}

export interface KhinsiderTrack {
  title: string;
  source_url: string;
  mp3_url?: string;
  flac_url?: string;
}

export interface KhinsiderPage {
  title: string;
  categories: KhinsiderCategory[];
  albums: KhinsiderAlbum[];
  tracks: KhinsiderTrack[];
  cover_url?: string;
}

export const KHINSIDER_HOME = 'https://downloads.khinsider.com/';

export class KhinsiderService {
  static fetchPage(url: string): Promise<KhinsiderPage> {
    return invoke<KhinsiderPage>('fetch_khinsider_page', { url });
  }

  static search(query: string): Promise<KhinsiderPage> {
    const searchUrl = `https://downloads.khinsider.com/search?search=${encodeURIComponent(query)}`;
    return this.fetchPage(searchUrl);
  }

  static resolveTrack(url: string): Promise<{ mp3_url?: string; flac_url?: string }> {
    return invoke('resolve_khinsider_track', { url });
  }

  static async downloadFile(
    url: string,
    outputDir: string,
    fileName: string,
    downloadId: string,
    subfolder?: string,
    onStatus?: (status: string) => void,
    onBeatGrid?: (result: BeatGridEmbedResult | null) => void,
  ): Promise<string> {
    const savedPath = await invoke<string>('download_khinsider_file', {
      url,
      outputDir,
      fileName,
      downloadId,
      subfolder,
    });
    const embedMode = useAppStore.getState().settings.autoEmbedBpmGrid;
    let gridRes: BeatGridEmbedResult | null = null;
    if (embedMode !== 'off' && savedPath.toLowerCase().endsWith('.mp3')) {
      onStatus?.('Embedding BPM & Grid...');
      gridRes = await maybeEmbedMp3BeatGrid(savedPath, embedMode, { isKnownSong: true });
      onBeatGrid?.(gridRes);
    }
    useAppStore.getState().addSessionCueTrack({
      path: savedPath,
      title: fileName.replace(/\.(mp3|flac)$/i, ''),
      source: 'khinsider',
      bpm: gridRes?.bpm ?? undefined,
      camelot: gridRes?.camelot ?? undefined,
    });
    return savedPath;
  }

  static cancelDownload(downloadId: string): Promise<void> {
    return invoke('cancel_khinsider_download', { downloadId });
  }
}
