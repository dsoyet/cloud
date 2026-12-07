import {
  createEffect,
  createSignal,
  onCleanup,
  untrack,
  type Accessor,
} from 'solid-js';
import { cachedCover } from './api';
import { getCoverUrl, type FileItem } from './model';

interface CoverSource {
  url: string;
  image: string;
}

export function createCoverSources(files: Accessor<FileItem[]>) {
  const [sources, setSources] = createSignal<Record<string, CoverSource>>({});
  createEffect(() => {
    const targets = files().flatMap((file) => {
      const url = getCoverUrl(file);
      return file.fid && url ? [{ fid: file.fid, url }] : [];
    });
    const retained = untrack(sources);
    const initial: Record<string, CoverSource> = {};
    for (const target of targets) {
      const entry = retained[target.fid];
      if (entry?.url === target.url) initial[target.fid] = entry;
    }
    setSources(initial);
    let active = true;
    onCleanup(() => {
      active = false;
    });
    const tasks = targets.filter((item) => !initial[item.fid]);

    function display(item: { fid: string; url: string }, image: string) {
      if (active)
        setSources((current) => ({
          ...current,
          [item.fid]: { url: item.url, image },
        }));
    }

    void (async () => {
      const missing: typeof tasks = [];
      // Local reads run first, so a cold image cannot delay the cached images behind it.
      for (let offset = 0; active && offset < tasks.length; offset += 4) {
        const batch = tasks.slice(offset, offset + 4);
        const results = await Promise.all(
          batch.map((item) => cachedCover(item.fid, item.url, false)),
        );
        if (!active) return;
        for (const [index, item] of batch.entries()) {
          const image = results[index]?.image;
          if (image) display(item, image);
          else missing.push(item);
        }
      }
      // Keep only one outstanding download for this view. Leaving a folder cancels its unsent work.
      for (const item of missing) {
        if (!active) return;
        const result = await cachedCover(item.fid, item.url, true);
        if (result.image) display(item, result.image);
        if (result.blocked) return;
      }
    })();
  });
  return (file: FileItem) => {
    const entry = file.fid ? sources()[file.fid] : undefined;
    return entry?.url === getCoverUrl(file) ? entry?.image : undefined;
  };
}
