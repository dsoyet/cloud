import { parseSRT, type SubtitleEntry } from './playback.ts';

export const isSubtitle = (name: string) => /\.(srt|subtrans)$/i.test(name);

function project(raw: string) {
  const scenes = JSON.parse(raw)?.scenes;
  const translated: SubtitleEntry[] = [];
  const original: SubtitleEntry[] = [];
  for (const scene of scenes) {
    for (const batch of scene.batches) {
      for (const key of ['translated', 'originals'] as const) {
        for (const line of batch[key] ?? []) {
          const { start, end, content } = line;
          if (
            !Number.isFinite(start) ||
            !Number.isFinite(end) ||
            end <= start ||
            typeof content !== 'string'
          )
            continue;
          const text = content.replace(/<[^>]+>/g, '').trim();
          if (text)
            (key === 'translated' ? translated : original).push({
              start,
              end,
              text,
            });
        }
      }
    }
  }
  return { translated, original };
}

export async function localSubtitles(
  video: string,
  files: readonly FileSystemFileHandle[],
  signal: AbortSignal,
) {
  const prefix = video.replace(/\.[^.]+$/, '').toLowerCase() + '.';
  function rank(name: string) {
    if (/\.(chinese|zh|zh-cn|chs|zh-hans)\.srt$/i.test(name)) return 0;
    if (/\.subtrans$/i.test(name)) return 1;
    return name.toLowerCase() === prefix + 'srt' ? 2 : 3;
  }
  const matches = files
    .filter(
      (f) => isSubtitle(f.name) && f.name.toLowerCase().startsWith(prefix),
    )
    .sort(
      (a, b) => rank(a.name) - rank(b.name) || a.name.localeCompare(b.name),
    );
  let fallback: SubtitleEntry[] = [];
  for (const handle of matches) {
    if (signal.aborted) return [];
    try {
      const file = await handle.getFile();
      if (file.size > 32 * 1024 * 1024 || signal.aborted) continue;
      const raw = await file.text();
      if (signal.aborted) return [];
      if (rank(handle.name) === 1) {
        const { translated, original } = project(raw);
        if (translated.length) return translated;
        if (!fallback.length) fallback = original;
      } else {
        const entries = parseSRT(raw).filter((e) => e.end > e.start);
        if (entries.length) return entries;
      }
    } catch {
      // A missing or malformed sidecar must not interrupt playback.
    }
  }
  return fallback;
}
