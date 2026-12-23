export interface FileItem {
  local?: FileSystemFileHandle;
  localSubtitles?: FileSystemFileHandle[];
  fid?: string;
  cid?: string;
  n: string;
  pc?: string;
  sha?: string;
  iv: number;
  ec: number;
  u?: string;
  size?: number;
  modifiedAt?: string;
}

export interface PathItem {
  name: string;
  cid: string;
}
export interface PageData {
  data: FileItem[];
  count: number;
  path: PathItem[];
}

export const WEB = 'https://115.com';
export const API = 'https://webapi.115.com';
export const CDN = 'https://cdnimg.115.com';
export const PAGE_SIZE = 100;

export function normalizeColumns(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(10, Math.max(2, Math.round(value)))
    : 5;
}

export function id(value: unknown): string | undefined {
  if (
    typeof value !== 'string' &&
    !(typeof value === 'number' && Number.isSafeInteger(value))
  )
    return;
  return /^\d{1,32}$/.test(String(value)) ? String(value) : undefined;
}

export function fileRoute(url: string) {
  try {
    const u = new URL(url);
    return u.origin === WEB && /^\/storage\/allfiles\/?$/.test(u.pathname);
  } catch {
    return false;
  }
}

export function routeCid(url: string): string | undefined {
  const u = new URL(url);
  const value = u.searchParams.get('cid');
  return value === null ? undefined : id(value);
}

export function nativeFolder(cid: string) {
  return WEB + '/storage/allfiles?cid=' + (id(cid) ?? '0');
}

export function playbackUrl(pickcode: string) {
  return /^[A-Za-z0-9]{1,64}$/.test(pickcode)
    ? WEB + '/players/video/' + pickcode
    : undefined;
}

export function isFolder(item: FileItem) {
  return !item.fid && Boolean(item.cid);
}

export function visibleFiles(items: FileItem[]) {
  return items.filter((item) => isFolder(item) || item.iv === 1);
}

export function getCoverUrl(item: FileItem) {
  try {
    if (item.u) {
      const url = new URL(item.u);
      if (
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        (url.hostname.endsWith('.115.com') ||
          url.hostname.endsWith('.115cdn.com'))
      ) {
        if (/^\?x-oss-process=style(?:\/|%2F)128(?:&t=\d+)?$/i.test(url.search))
          url.search = '';
        return url.href;
      }
    }
  } catch {
    /* Fall back to the legacy SHA thumbnail. */
  }
  return item.ec === 1 && item.sha && /^[a-f0-9]{40}$/i.test(item.sha)
    ? CDN + '/thumb/' + item.sha + '.jpg'
    : '';
}

function entry(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

export function parsePage(value: unknown): PageData {
  const response = entry(value);
  if (
    !(response.state === true || response.state === 1) ||
    !Array.isArray(response.data)
  ) {
    throw new Error('目录读取失败。请在官方界面检查 115 登录状态。');
  }
  const data = response.data.flatMap((raw): FileItem[] => {
    const f = entry(raw);
    const fid = id(f.fid);
    const cid = id(f.cid);
    const name = typeof f.n === 'string' ? f.n : f.file_name;
    if (typeof name !== 'string' || (!fid && !cid)) return [];
    const size = id(f.s ?? f.file_size);
    const epoch = id(f.te ?? f.user_utime);
    const seconds = epoch ? Number(epoch) : 0;
    return [
      {
        n: name,
        fid,
        cid,
        iv: Number(f.iv) || 0,
        ec: Number(f.ec) || 0,
        pc:
          typeof f.pc === 'string'
            ? f.pc
            : typeof f.pick_code === 'string'
              ? f.pick_code
              : undefined,
        u: typeof f.u === 'string' ? f.u : undefined,
        sha: typeof f.sha === 'string' ? f.sha : undefined,
        ...(size && Number.isSafeInteger(Number(size))
          ? { size: Number(size) }
          : {}),
        ...(seconds > 0 && seconds < 253402300800
          ? { modifiedAt: new Date(seconds * 1000).toISOString() }
          : {}),
      },
    ];
  });
  const path = (Array.isArray(response.path) ? response.path : []).flatMap(
    (raw) => {
      const p = entry(raw);
      const cid = id(p.cid);
      return cid && typeof p.name === 'string' ? [{ name: p.name, cid }] : [];
    },
  );
  return {
    data,
    path,
    count: Math.max(data.length, Number(response.count) || 0),
  };
}

export function directoryUrl(cid: string, offset: number, limit: number) {
  if (
    !id(cid) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 1000000 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 200
  )
    throw new Error('目录参数无效。');
  const url = new URL('/files', API);
  url.search = new URLSearchParams({
    aid: '1',
    cid,
    offset: String(offset),
    limit: String(limit),
    type: '0',
    show_dir: '1',
    fc_mix: '1',
    natsort: '1',
    count_folders: '1',
    format: 'json',
    o: 'file_name',
    asc: '1',
    custom_order: '0',
  }).toString();
  return url;
}
