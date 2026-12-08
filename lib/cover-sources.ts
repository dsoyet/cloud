import {
  createEffect,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from 'solid-js';
import { cachedCover, recordCoverHit } from './api';
import { readLegacyCover } from './legacy-cover-cache';
import { getCoverUrl, type FileItem } from './model';

export function createCoverSources(files: Accessor<FileItem[]>) {
  const [sources, setSources] = createSignal<Record<string, string>>({});
  createEffect(() => {
    const targets = files().flatMap((file) => {
      const url = getCoverUrl(file);
      return file.fid ? [{ fid: file.fid, url }] : [];
    });
    const retained = untrack(sources);
    const initial: Record<string, string> = {};
    for (const target of targets) {
      const image = retained[target.fid];
      if (image) initial[target.fid] = image;
    }
    setSources(initial);
    let active = true;
    onCleanup(() => {
      active = false;
    });
    const tasks = targets.filter((item) => !initial[item.fid]);

    function display(fid: string, image: string) {
      if (active)
        setSources((current) => ({
          ...current,
          [fid]: image,
        }));
    }

    void (async () => {
      const missing: typeof tasks = [];
      // Local reads run first, so a cold image cannot delay the cached images behind it.
      for (let offset = 0; active && offset < tasks.length; offset += 4) {
        const batch = tasks.slice(offset, offset + 4);
        const results = await Promise.all(
          batch.map(async (item) => {
            const local = await cachedCover(item.fid, item.url, false);
            if (local.image || !active) return local.image;
            const legacy = await readLegacyCover(item.fid);
            if (legacy && active) recordCoverHit();
            return legacy;
          }),
        );
        if (!active) return;
        for (const [index, item] of batch.entries()) {
          const image = results[index];
          if (image) display(item.fid, image);
          else if (item.url) missing.push(item);
        }
      }
      // Keep only one outstanding download for this view. Leaving a folder cancels its unsent work.
      for (const item of missing) {
        if (!active) return;
        const result = await cachedCover(item.fid, item.url, true);
        if (result.image) display(item.fid, result.image);
        if (result.blocked) return;
      }
    })();
  });
  return (file: FileItem) => (file.fid ? sources()[file.fid] : undefined);
}
