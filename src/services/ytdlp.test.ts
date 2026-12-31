import { beforeEach, describe, expect, it, vi } from 'vitest';

const { execute, sidecar } = vi.hoisted(() => ({
  execute: vi.fn(),
  sidecar: vi.fn(() => ({
    execute,
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    on: vi.fn(),
    spawn: vi.fn().mockResolvedValue({ kill: vi.fn().mockResolvedValue(undefined) }),
  })),
}));

vi.mock('@tauri-apps/plugin-shell', () => ({
  Command: { sidecar },
}));

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn().mockResolvedValue(null),
}));

const { exists } = vi.hoisted(() => ({
  exists: vi.fn().mockResolvedValue(true),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke,
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists,
  remove: vi.fn().mockResolvedValue(undefined),
  rename: vi.fn().mockResolvedValue(undefined),
}));

import { YtDlpService } from './ytdlp';

describe('YtDlpService', () => {
  beforeEach(() => {
    execute.mockReset();
    sidecar.mockClear();
  });

  it('does not disable TLS certificate verification when fetching info', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({ title: 'Example', formats: [] }),
      stderr: '',
    });

    await YtDlpService.fetchVideoInfo('https://example.com/video');

    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    const args = calls[0][1];
    expect(args).not.toContain('--no-check-certificate');
    expect(args[args.length - 1]).toBe('https://example.com/video');
  });

  it('does not overwrite an existing output file', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });

    await YtDlpService.downloadMedia({
      url: 'https://example.com/video',
      format: 'mp3',
      outputDir: 'C:\\Downloads',
    }, vi.fn());
    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    expect(calls[0][1]).toContain('--no-overwrites');
  });

  it('embeds ID3 metadata and formats MP3 filenames with artist and title', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });

    await YtDlpService.downloadMedia({
      url: 'https://example.com/song',
      format: 'mp3',
      outputDir: 'C:\\Music',
    }, vi.fn());

    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    const args = calls[0][1];
    expect(args).toContain('--embed-metadata');
    expect(args).toContain('-o');
    const oIndex = args.indexOf('-o');
    expect(args[oIndex + 1]).toBe('%(artist,creator,uploader)s - %(title)s.%(ext)s');
  });

  it('defaults to H.264/H.265 sorting preference (smart mode) for MP4 downloads', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });

    await YtDlpService.downloadMedia({
      url: 'https://example.com/video',
      format: 'mp4',
      outputDir: 'C:\\Videos',
    }, vi.fn());

    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    const args = calls[0][1];
    expect(args).toContain('-f');
    expect(args[args.indexOf('-f') + 1]).toBe('bv*+ba/b');
    expect(args).toContain('-S');
    const sIndex = args.indexOf('-S');
    expect(args[sIndex + 1]).toBe('res:1080,vcodec:h264,vcodec:h265,acodec:m4a');
    expect(args).toContain('--merge-output-format');
  });

  it('honors H.265 sorting preference when explicitly requested', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });

    await YtDlpService.downloadMedia({
      url: 'https://example.com/video',
      format: 'mp4',
      videoCodec: 'h265',
      outputDir: 'C:\\Videos',
    }, vi.fn());

    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    const args = calls[0][1];
    expect(args).toContain('-S');
    const sIndex = args.indexOf('-S');
    expect(args[sIndex + 1]).toBe('res:1080,vcodec:h265,vcodec:h264,acodec:m4a');
  });

  it('honors H.264 sorting preference when explicitly requested', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });

    await YtDlpService.downloadMedia({
      url: 'https://example.com/video',
      format: 'mp4',
      videoCodec: 'h264',
      outputDir: 'C:\\Videos',
    }, vi.fn());

    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    const args = calls[0][1];
    expect(args).toContain('-S');
    const sIndex = args.indexOf('-S');
    expect(args[sIndex + 1]).toBe('res:1080,vcodec:h264,vcodec:h265,acodec:m4a');
  });

  it('uses --remux-video mp4 and VIDEO suffix for video-only downloads', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });

    await YtDlpService.downloadMedia({
      url: 'https://example.com/video',
      format: 'video-only',
      outputDir: 'C:\\Videos',
    }, vi.fn());

    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    const args = calls[0][1];
    expect(args).toContain('-f');
    expect(args[args.indexOf('-f') + 1]).toBe('bv*/b');
    expect(args).toContain('-S');
    expect(args[args.indexOf('-S') + 1]).toBe('res:1080,vcodec:h264,vcodec:h265');
    expect(args).toContain('--remux-video');
    expect(args).toContain('mp4');
    const oIndex = args.indexOf('-o');
    expect(args[oIndex + 1]).toBe('%(title)s-VIDEO.%(ext)s');
  });

  it('passes conservative concurrent fragments and playlist-aware sleep pacing by default', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });

    await YtDlpService.downloadMedia({
      url: 'https://example.com/video',
      format: 'mp4',
      outputDir: 'C:\\Videos',
    }, vi.fn());

    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    const singleArgs = calls[0][1];
    expect(singleArgs).toContain('--concurrent-fragments');
    expect(singleArgs).toContain('4');
    expect(singleArgs).toContain('--sleep-requests');
    expect(singleArgs).toContain('0.5');
    expect(singleArgs).not.toContain('--min-sleep-interval');
    expect(singleArgs).not.toContain('youtube:player_client=android,web');

    await YtDlpService.downloadMedia({
      url: 'https://www.youtube.com/playlist?list=PL123',
      format: 'mp4',
      outputDir: 'C:\\Videos',
    }, vi.fn());

    const playlistArgs = (sidecar.mock.calls as unknown as [string, string[]][])[1][1];
    expect(playlistArgs).toContain('--sleep-requests');
    expect(playlistArgs).toContain('1.5');
    expect(playlistArgs).toContain('--min-sleep-interval');
  });

  it('includes flat-playlist in fetchVideoInfo without hardcoding player_client overrides', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({ title: 'Example', formats: [] }),
      stderr: '',
    });

    await YtDlpService.fetchVideoInfo('https://example.com/video');

    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    const args = calls[0][1];
    expect(args).not.toContain('youtube:player_client=android,web');
    expect(args).toContain('--flat-playlist');
    expect(args).toContain('--no-check-formats');
  });

  it('aborts fetchVideoInfo cleanly and kills spawned child when AbortSignal aborts', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      YtDlpService.fetchVideoInfo('https://example.com/video', undefined, undefined, controller.signal),
    ).rejects.toThrow('Link inspection cancelled');
    expect(sidecar).not.toHaveBeenCalled();

    const killMock = vi.fn().mockResolvedValue(undefined);
    sidecar.mockImplementationOnce(() => ({
      execute,
      stdout: { on: vi.fn() },
      stderr: { on: vi.fn() },
      on: vi.fn(),
      spawn: vi.fn().mockResolvedValue({ kill: killMock }),
    }));

    const activeController = new AbortController();
    const pending = YtDlpService.fetchVideoInfo(
      'https://example.com/video',
      undefined,
      undefined,
      activeController.signal,
    );
    await new Promise((r) => setTimeout(r, 10));
    activeController.abort();
    await new Promise((r) => setTimeout(r, 10));
    expect(killMock).toHaveBeenCalled();
    void pending.catch(() => {});
  });

  it('correctly maps playlist items when in flat-playlist mode', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({
        title: 'Test Playlist',
        _type: 'playlist',
        entries: [
          { id: 'track123456', title: 'Track One' },
          { id: 'track789012', title: '', url: 'https://example.com/watch?v=track789012' }
        ]
      }),
      stderr: '',
    });

    const info = await YtDlpService.fetchVideoInfo('https://example.com/playlist');
    expect(info.isPlaylist).toBe(true);
    expect(info.entries?.length).toBe(2);
    expect(info.entries?.[0].title).toBe('Track One');
    expect(info.entries?.[0].url).toBe('https://www.youtube.com/watch?v=track123456');
    expect(info.entries?.[0].thumbnail).toBe('https://i.ytimg.com/vi/track123456/mqdefault.jpg');
    expect(info.entries?.[1].url).toBe('https://example.com/watch?v=track789012');
    expect(info.entries?.[1].thumbnail).toBe('https://i.ytimg.com/vi/track789012/mqdefault.jpg');
  });

  it('embeds cover art without writing standalone thumbnail files to disk across mp4, mp3, and video-only', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });

    for (const format of ['mp4', 'mp3', 'video-only'] as const) {
      sidecar.mockClear();
      await YtDlpService.downloadMedia({
        url: 'https://example.com/media',
        format,
        outputDir: 'C:\\Media',
      }, vi.fn());

      const calls = sidecar.mock.calls as unknown as [string, string[]][];
      const args = calls[0][1];

      expect(args).toContain('--embed-thumbnail');
      expect(args).not.toContain('--write-thumbnail');
      expect(args).toContain('--convert-thumbnails');
      const convIdx = args.indexOf('--convert-thumbnails');
      expect(args[convIdx + 1]).toBe('jpg');
      expect(args).toContain('--embed-metadata');
    }
  });

  it('passes --js-runtimes quickjs when qjs sidecar exists in setup_ffmpeg_location', async () => {
    invoke.mockResolvedValueOnce('C:\\Temp\\eltoolkit_ffmpeg');
    exists.mockResolvedValueOnce(true);
    execute.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({ title: 'Example', formats: [] }),
      stderr: '',
    });

    await YtDlpService.fetchVideoInfo('https://example.com/video');

    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    const args = calls[0][1];
    expect(args).toContain('--js-runtimes');
    expect(args[args.indexOf('--js-runtimes') + 1]).toBe('quickjs:C:\\Temp\\eltoolkit_ffmpeg\\qjs.exe');
  });

  it('passes --trim-filenames 140 for long TikTok/Instagram/Twitter captions', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: '',
      stderr: '',
    });

    await YtDlpService.downloadMedia({
      url: 'https://www.tiktok.com/@user/video/1234567890',
      format: 'mp4',
      outputDir: 'C:\\Videos',
    }, vi.fn());

    const calls = sidecar.mock.calls as unknown as [string, string[]][];
    const args = calls[0][1];
    expect(args).toContain('--trim-filenames');
    expect(args[args.indexOf('--trim-filenames') + 1]).toBe('140');
  });

  it('prefers webpage_url over bare id when expanding Instagram/Twitter carousels', async () => {
    execute.mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({
        _type: 'playlist',
        title: 'Instagram Carousel',
        entries: [
          { id: 'item_1', title: 'Clip 1', webpage_url: 'https://www.instagram.com/p/abc123/?img_index=1' },
          { id: 'item_2', title: 'Clip 2', url: 'https://x.com/user/status/999/video/2' },
        ],
      }),
      stderr: '',
    });

    const info = await YtDlpService.fetchVideoInfo('https://www.instagram.com/p/abc123/');
    expect(info.isPlaylist).toBe(true);
    expect(info.entries?.[0].url).toBe('https://www.instagram.com/p/abc123/?img_index=1');
    expect(info.entries?.[1].url).toBe('https://x.com/user/status/999/video/2');
  });
});
