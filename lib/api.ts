import { browser } from 'wxt/browser';
import { createSignal } from 'solid-js';
import type { Command } from './backend';
import { PAGE_SIZE, type PageData } from './model';
import type { VideoInfo } from './playback';

export type { FileItem } from './model';
export { getCoverUrl, isFolder } from './model';
export const [reqCount, setReqCount] = createSignal(0);

async function request<T>(message: Command): Promise<T> {
  setReqCount((count) => count + 1);
  const reply: { value?: T; error?: string } | undefined =
    await browser.runtime.sendMessage(message);
  if (!reply || 'error' in reply)
    throw new Error(reply?.error || '扩展后台未响应。');
  return reply.value as T;
}

export function fetchFiles(cid: string, offset = 0, limit = PAGE_SIZE) {
  return request<PageData>({ type: 'explorer:list', cid, offset, limit });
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

export function cachedCover(url: string) {
  return request<string | null>({ type: 'explorer:image', url }).catch(
    () => null,
  );
}
