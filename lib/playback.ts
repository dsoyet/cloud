import { API, id, isFolder, type PageData } from './model.ts';

export interface VideoInfo {
  video_url: string;
  file_name: string;
  parent_id: string;
}

export const legacyPlayback = {
  fov: 1.465,
  minZ: 0.1,
  seekSeconds: 60,
  seekRepeatMs: 150,
  hls: {
    maxBufferLength: 2,
    maxMaxBufferLength: 2,
    manifestLoadingMaxRetry: 1,
    manifestLoadingRetryDelay: 500,
    levelLoadingMaxRetry: 1,
    levelLoadingRetryDelay: 500,
    fragLoadingMaxRetry: 2,
    fragLoadingRetryDelay: 300,
  },
} as const;

export const usesStereo = (width: number, height: number) => {
  const ratio = width / height;
  return ratio > 1.8 && ratio < 2.2;
};

export function mediaUrl(value: unknown) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value.replace(/^http:/i, 'https:'));
    const host = url.hostname;
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      (!url.port || url.port === '443') &&
      (host === '115.com' ||
        host.endsWith('.115.com') ||
        host.endsWith('.115cdn.com') ||
        host.endsWith('.115cdn.net') ||
        host === 'anxia.com' ||
        host.endsWith('.anxia.com'))
    ) {
      return url.href;
    }
  } catch {
    /* A media URL is optional while 115 is transcoding. */
  }
  return '';
}

function videoApiUrl(endpoint: 'video' | 'download', pickcode: string) {
  if (!/^[A-Za-z0-9]{1,64}$/.test(pickcode)) throw new Error('视频标识无效。');
  const url = new URL('/files/' + endpoint, API);
  url.searchParams.set('pickcode', pickcode);
  return url;
}

export async function readVideo(
  pickcode: string,
  request = fetch,
): Promise<VideoInfo> {
  const response = await request(videoApiUrl('video', pickcode), {
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('获取视频信息失败。');
  const data = await response.json();
  if (!data?.state)
    throw new Error(
      Number(data?.code) === 911
        ? '115 要求验证，请打开官方播放器。'
        : '获取视频信息失败。',
    );
  return {
    video_url: mediaUrl(data.video_url),
    file_name: typeof data.file_name === 'string' ? data.file_name : pickcode,
    parent_id: id(data.parent_id) ?? '',
  };
}

export async function readSubtitle(pickcode: string, request = fetch) {
  const response = await request(videoApiUrl('download', pickcode), {
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return null;
  const raw = await subtitleText(response);
  if (!raw) return null;
  let url: string;
  try {
    const data = JSON.parse(raw);
    url = mediaUrl(data?.file_url || data?.url);
  } catch {
    return raw;
  }
  if (!url) return null;
  for (let retry = 0; retry < 3; retry++) {
    const download = await request(url, {
      credentials: 'include',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(7000),
    }).catch(() => undefined);
    if (download?.ok) {
      const text = await subtitleText(download).catch(() => null);
      if (text) return text;
    }
    if (retry < 2) await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return null;
}

async function subtitleText(response: Response) {
  const maxBytes = 1024 * 1024;
  if (
    !response.body ||
    Number(response.headers.get('content-length')) > maxBytes
  )
    return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      size += chunk.value.length;
      if (size > maxBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export interface PlaylistItem {
  pickcode: string;
  name: string;
  cid: string;
}
type ReadPage = (
  cid: string,
  offset: number,
  limit: number,
) => Promise<PageData>;

export async function loadPlaylist(
  cid: string,
  read: ReadPage,
  signal?: AbortSignal,
) {
  const byCode = new Map<string, PlaylistItem>();
  let offset = 0;
  while (offset <= 1000000 && !signal?.aborted) {
    const page = await read(cid, offset, 100).catch(() => undefined);
    if (!page?.data.length || signal?.aborted) break;
    for (const f of page.data) {
      if (f.iv === 1 && f.pc)
        byCode.set(f.pc, { pickcode: f.pc, name: f.n, cid });
    }
    offset += page.data.length;
    if (offset >= page.count) break;
  }
  return [...byCode.values()].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
}

export interface SubtitleEntry {
  start: number;
  end: number;
  text: string;
}

export function parseSRT(raw: string): SubtitleEntry[] {
  const result: SubtitleEntry[] = [];
  const blocks = raw.replace(/\r\n?/g, '\n').split(/\n\n+/);
  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (lines.length < 2) continue;
    const match = lines[1]?.match(
      /(\d{2}):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d{2}):(\d{2}):(\d{2})[,.](\d{3})/,
    );
    if (!match) continue;
    const number = (part: number) => Number(match[part]);
    const start =
      number(1) * 3600 + number(2) * 60 + number(3) + number(4) / 1000;
    const end =
      number(5) * 3600 + number(6) * 60 + number(7) + number(8) / 1000;
    const text = lines
      .slice(2)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (text) result.push({ start, end, text });
  }
  return result;
}

export async function findSubtitle(
  name: string,
  cid: string,
  parent: string,
  read: ReadPage,
  signal: AbortSignal,
) {
  const base = name.replace(/\.[^.]+$/, '').toLowerCase();
  if (!base) return;
  const folders = [...new Set([cid, parent].filter((value) => id(value)))];
  const searched = new Set<string>();
  while (folders.length && !signal.aborted) {
    const current = folders.shift()!;
    if (searched.has(current)) continue;
    searched.add(current);
    let offset = 0;
    while (offset <= 1000000 && !signal.aborted) {
      const page = await read(current, offset, 200).catch(() => undefined);
      if (!page?.data.length || signal.aborted) break;
      for (const f of page.data) {
        const fileName = f.n.toLowerCase();
        if (f.pc && fileName.startsWith(base) && /\.(srt|ass)$/.test(fileName))
          return f.pc;
        if (isFolder(f) && fileName === base) folders.push(f.cid!);
      }
      offset += page.data.length;
      if (offset >= page.count) break;
    }
  }
}
