import { isSubtitle } from './local-subtitles.ts';
import type { FileItem, PageData } from './model.ts';

export const ROOT = '/';
export const cloud = { cid: '0', name: '115网盘' };
export const extensions = ['.mp4', '.m4v', '.mov', '.webm', '.mkv'];
type Directory = FileSystemDirectoryHandle & {
  values(): AsyncIterableIterator<
    FileSystemDirectoryHandle | FileSystemFileHandle
  >;
  queryPermission(options: { mode: 'read' }): Promise<PermissionState>;
  requestPermission(options: { mode: 'read' }): Promise<PermissionState>;
};
export type Mount = { cid: string; name: string; handle: Directory };
export const picker = globalThis as unknown as {
  showDirectoryPicker(options: { mode: 'read' }): Promise<Directory>;
  showOpenFilePicker(options: {
    multiple: boolean;
    types: { description: string; accept: Record<string, string[]> }[];
  }): Promise<FileSystemFileHandle[]>;
};
export async function mounts(change?: Mount | string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open('explorer-mounts', 1);
    req.onupgradeneeded = () =>
      req.result.createObjectStore('roots', { keyPath: 'cid' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<Mount[]>((resolve, reject) => {
      const tx = db.transaction('roots', change ? 'readwrite' : 'readonly');
      const store = tx.objectStore('roots');
      if (typeof change === 'string') store.delete(change);
      else if (change) store.put(change);
      const all = store.getAll();
      tx.oncomplete = () => resolve(all.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
const collator = new Intl.Collator('zh-CN', { numeric: true });
export function mountFor(roots: Mount[], cid: string) {
  return roots.find((m) => cid === m.cid || cid.startsWith(m.cid + '/'));
}
export async function localPage(
  roots: Mount[],
  cid: string,
): Promise<PageData> {
  const data: FileItem[] = [];
  const path = [{ cid: ROOT, name: '根目录' }];
  if (cid === ROOT) {
    for (const root of [
      cloud,
      ...roots.slice().sort((a, b) => collator.compare(a.name, b.name)),
    ])
      data.push({ cid: root.cid, n: root.name, iv: 0, ec: 0 });
  } else {
    const mount = mountFor(roots, cid);
    if (!mount) throw Error('挂载已移除');
    if ((await mount.handle.queryPermission({ mode: 'read' })) !== 'granted')
      throw new DOMException('需要重新授权', 'NotAllowedError');
    let dir: FileSystemDirectoryHandle = mount.handle;
    let key = mount.cid;
    path.push({ cid: key, name: mount.name });
    for (const name of cid.slice(key.length).split('/').filter(Boolean)) {
      dir = await dir.getDirectoryHandle(name);
      key += '/' + name;
      path.push({ cid: key, name });
    }
    const localSubtitles: FileSystemFileHandle[] = [];
    for await (const handle of (dir as Directory).values()) {
      const n = handle.name;
      if (handle.kind === 'directory')
        data.push({ cid: key + '/' + n, n, iv: 0, ec: 0 });
      else if (isSubtitle(n)) localSubtitles.push(handle);
      else if (extensions.some((ext) => n.toLowerCase().endsWith(ext)))
        data.push({
          fid: key + '/' + n,
          n,
          iv: 1,
          ec: 0,
          local: handle,
          localSubtitles,
        });
    }
    data.sort((a, b) => a.iv - b.iv || collator.compare(a.n, b.n));
  }
  return { data, count: data.length, path };
}
