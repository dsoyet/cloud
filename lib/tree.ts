import { fetchFiles } from './api';
import { isFolder } from './model';
export interface TreeNode {
  name: string;
  cid: string;
}

const cache = new Map<string, TreeNode[]>();
let gate = Promise.resolve();
export function loadFolders(cid: string, fresh = false): Promise<TreeNode[]> {
  const previous = cache.get(cid);
  if (previous && !fresh) return Promise.resolve(previous);
  const result = gate.then(async () => {
    if (fresh && cid === '0') cache.clear();
    const page = await fetchFiles(cid, 0, 200, fresh);
    const folders = page.data
      .filter(isFolder)
      .map((file) => ({ cid: file.cid!, name: file.n }));
    if (cache.size >= 48) cache.delete(cache.keys().next().value!);
    cache.set(cid, folders);
    return folders;
  });
  gate = result
    .then(
      () => {},
      () => {},
    )
    .then(() => new Promise((resolve) => setTimeout(resolve, 300)));
  return result;
}
