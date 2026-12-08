import { API, directoryUrl, id, PAGE_SIZE, parsePage } from './model.ts';

export type Command =
  | { type: 'explorer:video'; pickcode: string }
  | { type: 'explorer:subtitle'; pickcode: string }
  | { type: 'explorer:list'; cid: string; offset: number; limit: number }
  | { type: 'explorer:covers'; cid: string; offset: number }
  | { type: 'explorer:image'; fid: string; url: string; load: boolean };

export const pause = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export class DirectoryError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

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
  if (!response.ok)
    throw new DirectoryError(response.status, '115 目录服务未响应。');
  return parsePage(await response.json());
}

let directoryQueue = Promise.resolve();
let nextDirectoryRead = 0;
let directoryBlockedUntil = 0;
let queuedDirectories = 0;

export function queuedList(
  cid: string,
  offset: number,
  limit: number,
  request: typeof fetch,
  signal?: AbortSignal,
) {
  if (queuedDirectories >= 32)
    return Promise.reject(
      new DirectoryError(429, '115 目录队列已满，请稍后重试。'),
    );
  queuedDirectories++;
  const result = directoryQueue
    .then(async () => {
      signal?.throwIfAborted();
      if (Date.now() < directoryBlockedUntil)
        throw new DirectoryError(429, '115 目录请求受限，请稍后重试。');
      const wait = nextDirectoryRead - Date.now();
      if (wait > 0) await pause(wait);
      signal?.throwIfAborted();
      nextDirectoryRead = Date.now() + 300;
      return list(cid, offset, limit, async (input, options) => {
        const response = await request(
          input,
          signal && options?.signal
            ? { ...options, signal: AbortSignal.any([signal, options.signal]) }
            : options,
        );
        const retryAfter = response.status === 429 || response.status === 503;
        if (retryAfter) {
          directoryBlockedUntil = Date.now() + 60_000;
          throw new DirectoryError(429, '115 目录请求受限，请稍后重试。');
        }
        return response;
      });
    })
    .finally(() => {
      queuedDirectories--;
    });
  directoryQueue = result.then(
    () => {},
    () => {},
  );
  return result;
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
