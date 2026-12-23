import { CDN, id } from './model.ts';

export interface CoverResult {
  image: string | null;
  hit?: boolean;
  blocked?: boolean;
}

interface CoverRecord {
  fid: string;
  image: Blob;
  inserted: number;
  version?: number;
  size?: number;
  lastModified?: number;
}

const EMPTY: CoverResult = { image: null };
const MAX_BYTES = 2 * 1024 * 1024;
const LOCAL_VERSION = 3; // Projected SBS and content-selected frames.
const MAX_FAILED_REQUESTS = 10000;
const DOWNLOAD_GAP = 400;

function coverKey(path: string) {
  // The 115 CDN rotates these two signed segments while keeping the image path.
  return path.replace(/^\/[a-f0-9]{32}\/[a-f0-9]{8}(?=\/)/i, '');
}

export function coverIdentity(fid: string, raw: string) {
  if (!id(fid) || fid === '0' || raw.length > 4096) return;
  try {
    const url = new URL(raw);
    if (url.origin !== CDN || url.username || url.password) return;
    if (
      !/^\/(?:thumb\/[^/]|cover\/[^/]|[a-f0-9]{32,64}(?:[/.]|$))/i.test(
        url.pathname,
      )
    )
      return;
    url.hash = '';
    return { fid, key: coverKey(url.pathname), url: url.href };
  } catch {
    return;
  }
}

let opening: Promise<IDBDatabase> | undefined;
function openCache() {
  if (!opening) {
    opening = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('explorer-cover-cache', 3);
      req.onupgradeneeded = (event) => {
        const db = req.result;
        const access = db.createObjectStore('access', { keyPath: 'fid' });
        access.createIndex('at', 'at');
        if (!event.oldVersion) {
          db.createObjectStore('covers', { keyPath: 'fid' });
          return;
        }
        if (db.objectStoreNames.contains('totals'))
          db.deleteObjectStore('totals');
        const covers = req.transaction!.objectStore('covers');
        covers.deleteIndex('inserted');
        // Seed LRU from v1/v2 insertion times without rewriting the images.
        const scan = covers.openCursor();
        scan.onsuccess = () => {
          const cursor = scan.result;
          if (!cursor) return;
          const { fid, image, inserted } = cursor.value as CoverRecord;
          access.put({ fid, at: inserted, bytes: image.size });
          cursor.continue();
        };
      };
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          opening = undefined;
        };
        resolve(db);
      };
    }).catch((error) => {
      opening = undefined;
      throw error;
    });
  }
  return opening;
}

async function read(
  fid: string,
  file?: File,
): Promise<CoverRecord | undefined> {
  const db = await openCache();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['covers', 'access'], 'readwrite');
    const req = tx.objectStore('covers').get(fid);
    req.onsuccess = () => {
      const row = req.result as CoverRecord | undefined;
      if (
        !row ||
        (file &&
          (row.version !== LOCAL_VERSION ||
            row.size !== file.size ||
            row.lastModified !== file.lastModified))
      ) {
        resolve(undefined);
        return;
      }
      // A failed metadata touch must not prevent a cache hit.
      resolve(row);
      tx.objectStore('access').put({
        fid,
        at: Date.now(),
        bytes: row.image.size,
      });
    };
    tx.onabort = () => reject(tx.error);
  });
}

export function reclaimBytes(estimate: StorageEstimate, incoming: number) {
  const { usage, quota } = estimate;
  if (!quota || usage === undefined || incoming >= quota) return 0;
  // Above 98%, make room for the next image without purging unrelated data.
  return usage + incoming >= quota * 0.98 ? incoming : 0;
}

function evict(db: IDBDatabase, protect: string, remaining: number) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['access', 'covers'], 'readwrite');
    const scan = tx.objectStore('access').index('at').openCursor();
    scan.onsuccess = () => {
      const cursor = scan.result;
      if (!cursor) return;
      if (cursor.primaryKey !== protect) {
        remaining -= cursor.value.bytes;
        tx.objectStore('covers').delete(cursor.primaryKey);
        cursor.delete();
      }
      if (remaining > 0) cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
function put(db: IDBDatabase, record: CoverRecord) {
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['covers', 'access'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
    tx.objectStore('covers').put(record);
    tx.objectStore('access').put({
      fid: record.fid,
      at: Date.now(),
      bytes: record.image.size,
    });
  });
}
async function write(record: CoverRecord) {
  const db = await openCache();
  const bytes = record.image.size;
  const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
  if (estimate?.quota && bytes >= estimate.quota) return;
  const needed = reclaimBytes(estimate ?? {}, bytes);
  if (needed) await evict(db, record.fid, needed);
  try {
    await put(db, record);
  } catch (error) {
    // Quota estimates can lag behind writes. Commit eviction separately before one retry.
    if (
      !(error instanceof DOMException) ||
      !['QuotaExceededError', 'UnknownError', 'AbortError'].includes(error.name)
    )
      throw error;
    await evict(db, record.fid, bytes);
    await put(db, record);
  }
}

export async function localCover(
  fid: string,
  file: File,
  generate: () => Promise<Blob>,
) {
  if (!fid.startsWith('local:')) throw Error('无效的本地缓存键');
  const { size, lastModified } = file;
  const old = await read(fid, file).catch(() => undefined);
  if (old) return { image: old.image, hit: true };
  const image = await generate();
  await write({
    fid,
    image,
    version: LOCAL_VERSION,
    size,
    lastModified,
    inserted: Date.now(),
  }).catch(() => {});
  return { image, hit: false };
}

async function toDataUrl(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 4096) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + 4096));
  }
  return 'data:' + blob.type + ';base64,' + btoa(text);
}

async function responseImage(response: Response) {
  const type =
    response.headers.get('content-type')?.split(';', 1)[0]?.toLowerCase() ?? '';
  if (
    !response.body ||
    Number(response.headers.get('content-length')) > MAX_BYTES ||
    !/^image\/(jpeg|png|webp|avif|gif)$/.test(type)
  )
    return;
  const reader = response.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let size = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      size += result.value.length;
      if (size > MAX_BYTES) {
        await reader.cancel();
        return;
      }
      chunks.push(result.value.slice().buffer);
    }
  } finally {
    reader.releaseLock();
  }
  if (!size) return;
  const blob = new Blob(chunks, { type });
  const decoded = await createImageBitmap(blob).catch(() => undefined);
  if (!decoded) return;
  decoded.close();
  return blob;
}

let tail = Promise.resolve();
let nextDownload = 0;
let blockedUntil = 0;
const pending = new Map<string, Promise<CoverResult>>();
const failed = new Map<string, number>();
const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function thumbnail(
  fid: string,
  raw: string,
  load: boolean,
  request: typeof fetch,
): Promise<CoverResult> {
  if (!id(fid) || fid === '0') return EMPTY;
  const cached = await read(fid).catch(() => undefined);
  // The same file can switch between signed CDN routes or omit its cover URL.
  if (cached?.image instanceof Blob) {
    return { image: await toDataUrl(cached.image), hit: true };
  }
  const target = coverIdentity(fid, raw);
  if (!target) return EMPTY;
  const queueKey = fid + ':' + target.key;
  const active = pending.get(queueKey);
  if (active) return active;
  if (!load) return EMPTY;
  if (Date.now() < blockedUntil) return { ...EMPTY, blocked: true };
  if (Date.now() < (failed.get(queueKey) ?? 0)) return EMPTY;

  const download = tail
    .then(async () => {
      try {
        // Reuse any matching image from the previous extension cache during migration.
        const older = await caches
          .match(target.url, { cacheName: 'explorer-thumbnails-v1' })
          .catch(() => undefined);
        let image = older
          ? await responseImage(older).catch(() => undefined)
          : undefined;
        const legacyHit = Boolean(image);
        if (!image) {
          if (Date.now() < blockedUntil) return { ...EMPTY, blocked: true };
          const wait = nextDownload - Date.now();
          if (wait > 0) await sleep(wait);
          nextDownload = Date.now() + DOWNLOAD_GAP;
          const response = await request(target.url, {
            credentials: 'omit',
            redirect: 'error',
            cache: 'default',
            signal: AbortSignal.timeout(8000),
          });
          if (response.status === 429 || response.status === 503) {
            const retry = response.headers.get('retry-after');
            const elapsed =
              retry && /^\d+$/.test(retry)
                ? Number(retry) * 1000
                : retry
                  ? Date.parse(retry) - Date.now()
                  : 0;
            blockedUntil =
              Date.now() +
              Math.max(60_000, Number.isFinite(elapsed) ? elapsed : 0);
            return { ...EMPTY, blocked: true };
          }
          if (response.ok) image = await responseImage(response);
        }
        if (image) {
          await write({
            fid,
            image,
            inserted: Date.now(),
          }).catch(() => {});
          return { image: await toDataUrl(image), hit: legacyHit };
        }
      } catch {
        /* The default card remains available when a cover cannot be retrieved. */
      }
      if (failed.size >= MAX_FAILED_REQUESTS)
        failed.delete(failed.keys().next().value!);
      failed.set(queueKey, Date.now() + 60_000);
      return EMPTY;
    })
    .finally(() => pending.delete(queueKey));
  tail = download.then(
    () => {},
    () => {},
  );
  pending.set(queueKey, download);
  return download;
}
