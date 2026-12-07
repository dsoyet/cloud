import { API, CDN, directoryUrl, id, PAGE_SIZE, parsePage } from './model.ts';

export type Command =
  | { type: 'explorer:video'; pickcode: string }
  | { type: 'explorer:subtitle'; pickcode: string }
  | { type: 'explorer:list'; cid: string; offset: number; limit: number }
  | { type: 'explorer:covers'; cid: string; offset: number }
  | { type: 'explorer:image'; url: string };

export const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function list(
  cid: string,
  offset: number,
  limit: number,
  request = fetch,
) {
  const response = await request(directoryUrl(cid, offset, limit), {
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('115 目录服务未响应。');
  return parsePage(await response.json());
}

export async function generate(
  cid: string,
  offset: number,
  request = fetch,
  wait = pause,
) {
  const page = await list(cid, offset, PAGE_SIZE, request);
  const ids = [
    ...new Set(
      page.data
        .filter((file) => file.iv === 1 && file.ec === 0)
        .map((file) => id(file.fid))
        .filter((file) => file && file !== '0'),
    ),
  ].slice(0, 5);
  let generated = 0;
  let failed = false;
  for (const fid of ids) {
    if (generated) await wait(1000);
    try {
      const response = await request(new URL('/files/cover', API), {
        method: 'POST',
        credentials: 'include',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
        body: new URLSearchParams({ file_id: fid!, show: '1' }),
      });
      const reply = await response.json();
      if (!response.ok || !(reply?.state === true || reply?.state === 1))
        throw new Error();
      generated++;
    } catch {
      failed = true;
      break;
    }
  }
  if (generated) await wait(2500);
  return { generated, failed };
}

const pendingImages = new Map<string, Promise<string | null>>();
const MAX_THUMBNAIL = 512 * 1024;

async function readThumbnail(url: string): Promise<string | null> {
  const parsed = new URL(url);
  if (
    parsed.origin !== CDN ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    !/^\/(thumb|cover)\//.test(parsed.pathname)
  )
    return null;
  const cache = await caches.open('explorer-thumbnails-v1');
  let response = await cache.match(url);
  if (!response) {
    const fresh = await fetch(url, {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
    });
    if (
      !fresh.ok ||
      Number(fresh.headers.get('content-length')) > MAX_THUMBNAIL
    )
      return null;
    const type =
      fresh.headers.get('content-type')?.split(';', 1)[0]?.toLowerCase() ?? '';
    if (!/^image\/(jpeg|png|webp|avif|gif)$/.test(type) || !fresh.body)
      return null;
    const reader = fresh.body.getReader();
    const chunks: ArrayBuffer[] = [];
    let size = 0;
    try {
      while (true) {
        const result = await reader.read();
        if (result.done) break;
        size += result.value.length;
        if (size > MAX_THUMBNAIL) {
          await reader.cancel();
          return null;
        }
        chunks.push(result.value.slice().buffer);
      }
    } finally {
      reader.releaseLock();
    }
    if (!size) return null;
    response = new Response(new Blob(chunks, { type }), {
      headers: { 'Content-Type': type },
    });
    const keys = await cache.keys();
    for (const key of keys.slice(0, Math.max(0, keys.length - 95)))
      await cache.delete(key);
    await cache.put(url, response.clone()).catch(() => {});
  }
  const type = response.headers.get('content-type');
  const bytes = new Uint8Array(await response.arrayBuffer());
  let text = '';
  for (let i = 0; i < bytes.length; i += 4096)
    text += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return 'data:' + type + ';base64,' + btoa(text);
}

export function thumbnail(url: string) {
  const running = pendingImages.get(url);
  if (running) return running;
  if (pendingImages.size >= 2) return Promise.resolve(null);
  const next = readThumbnail(url)
    .catch(() => null)
    .finally(() => pendingImages.delete(url));
  pendingImages.set(url, next);
  return next;
}
