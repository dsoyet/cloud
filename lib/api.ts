import { browser } from 'wxt/browser';
import { createSignal } from 'solid-js';
import type { Command } from './backend';
import { PAGE_SIZE, type PageData } from './model';
import type { VideoInfo } from './playback';
import type { CoverResult } from './cover-cache';

export type { FileItem } from './model';
export { getCoverUrl, isFolder } from './model';
export const [requestStats, setRequestStats] = createSignal({
  api: 0,
  cover: 0,
  hits: 0,
});

async function request<T>(message: Command): Promise<T> {
  const reply: { value?: T; error?: string; network?: number } | undefined =
    await browser.runtime.sendMessage(message);
  const counted = reply?.network ?? 0;
  if (counted) {
    const kind = message.type === 'explorer:image' ? 'cover' : 'api';
    setRequestStats((stats) => ({ ...stats, [kind]: stats[kind] + counted }));
  }
  if (!reply || 'error' in reply)
    throw new Error(reply?.error || '扩展后台未响应。');
  return reply.value as T;
}

const directories = new Map<string, { page: PageData; expires: number }>();
const loading = new Map<string, Promise<PageData>>();

export function fetchFiles(
  cid: string,
  offset = 0,
  limit = PAGE_SIZE,
  fresh = false,
) {
  const key = [cid, offset, limit].join(':');
  const active = loading.get(key);
  if (active) return active;
  const previous = directories.get(key);
  if (!fresh && previous && previous.expires > Date.now())
    return Promise.resolve(previous.page);
  const next = request<PageData>({ type: 'explorer:list', cid, offset, limit })
    .then((page) => {
      directories.delete(key);
      if (directories.size >= 32)
        directories.delete(directories.keys().next().value!);
      directories.set(key, { page, expires: Date.now() + 30_000 });
      return page;
    })
    .finally(() => loading.delete(key));
  loading.set(key, next);
  return next;
}

export function fetchVideo(pickcode: string) {
  return request<VideoInfo>({ type: 'explorer:video', pickcode });
}

export function fetchSubtitle(pickcode: string) {
  return request<string | null>({ type: 'explorer:subtitle', pickcode });
}

export function genCovers(cid: string, offset: number) {
  return request<{ generated: number; failed: boolean }>({
    type: 'explorer:covers',
    cid,
    offset,
  });
}

export async function cachedCover(
  fid: string,
  url: string,
  load: boolean,
): Promise<CoverResult> {
  const result = await request<CoverResult>({
    type: 'explorer:image',
    fid,
    url,
    load,
  }).catch(() => ({ image: null }) as CoverResult);
  if (result.hit) recordCoverHit();
  return result;
}

export function recordCoverHit() {
  setRequestStats((stats) => ({ ...stats, hits: stats.hits + 1 }));
}
