import { BlobSource, Input, MP4, QTFF, WEBM, MATROSKA } from 'mediabunny';
import { usesStereo } from './playback';
import { projectLeftEye } from './cover-projection';
import { assessCover, candidateFractions } from './cover-quality';
import { ScanEngine } from './local-scan';
import { localCover } from './cover-cache';
import { recordCoverHit } from './api';
import type { FileItem } from './model';

// Only the extension document can request persistence, not the service worker.
void navigator.storage?.persist?.().catch(() => false);

async function sampleFrame(
  file: File,
  time: number,
  inspect: (frame: VideoFrame) => boolean,
) {
  let scan: ScanEngine | undefined;
  let timer: number | undefined;
  try {
    return await new Promise<boolean>((resolve, reject) => {
      timer = window.setTimeout(() => reject(Error('封面解码超时')), 15000);
      scan = new ScanEngine(file, (frame) => resolve(inspect(frame)), reject);
      scan.request(time);
    });
  } finally {
    clearTimeout(timer);
    scan?.dispose();
  }
}

async function generate(file: File, needed: () => boolean) {
  const input = new Input({
    source: new BlobSource(file),
    formats: [MP4, QTFF, WEBM, MATROSKA],
  });
  let duration: number;
  try {
    duration = await input.computeDuration().catch(() => 0);
  } finally {
    input.dispose();
  }
  const output = new OffscreenCanvas(0, 0);
  const sample = new OffscreenCanvas(64, 36);
  const ctx = sample.getContext('2d', { willReadFrequently: true })!;
  let best = -Infinity;
  const seen = new Set<number>();
  function inspect(frame: VideoFrame) {
    if (!needed() || seen.has(frame.timestamp)) return false;
    seen.add(frame.timestamp);
    const stereo = usesStereo(frame.displayWidth, frame.displayHeight);
    const source = stereo ? projectLeftEye(frame) : frame;
    ctx.drawImage(source, 0, 0, sample.width, sample.height);
    const { valid, score } = assessCover(
      ctx.getImageData(0, 0, sample.width, sample.height).data,
    );
    if (valid || score > best) {
      output.width =
        source instanceof VideoFrame ? source.displayWidth : source.width;
      output.height =
        source instanceof VideoFrame ? source.displayHeight : source.height;
      output.getContext('2d')!.drawImage(source, 0, 0);
      best = score;
    }
    return valid;
  }
  try {
    const times =
      Number.isFinite(duration) && duration > 0
        ? candidateFractions.map((f) => duration * f)
        : [0];
    for (const time of times) {
      if (!needed()) throw Error('已离开目录');
      if (await sampleFrame(file, time, inspect).catch(() => false)) break;
    }
    if (!needed() || best === -Infinity) throw Error('没有可用的封面画面');
    return await output.convertToBlob({ type: 'image/webp', quality: 0.95 });
  } finally {
    sample.width = sample.height = output.width = output.height = 0;
  }
}

type Job = { file: FileItem; listeners: Map<(image: Blob) => void, boolean> };
const jobs = new Map<string, Job>();
const queue = new Set<Job>();
let running = 0;
let paused = false;
export function pauseCovers(value: boolean) {
  paused = value;
  pump();
}
let scheduled = false;
function schedule() {
  if (scheduled) return;
  scheduled = true;
  window.setTimeout(() => {
    scheduled = false;
    pump();
  }, 0);
}
function pump() {
  while (!paused && running < 2 && queue.size) {
    let job = queue.values().next().value!;
    for (const candidate of queue) {
      if ([...candidate.listeners.values()].some(Boolean)) {
        job = candidate;
        break;
      }
    }
    queue.delete(job);
    running++;
    void run(job)
      .catch(() => {})
      .finally(() => {
        running--;
        if (!queue.has(job)) jobs.delete(job.file.fid!);
        pump();
      });
  }
}
async function run(job: Job) {
  const file = await job.file.local!.getFile();
  const result = await localCover(job.file.fid!, file, () => {
    if (paused && job.listeners.size) queue.add(job);
    if (paused || !job.listeners.size) throw Error('已离开目录');
    return generate(file, () => job.listeners.size > 0);
  });
  if (result.hit) recordCoverHit();
  for (const display of job.listeners.keys()) display(result.image);
}
export function observeCover(
  element: Element,
  file: FileItem,
  display: (url: string | undefined) => void,
) {
  let disposed = false;
  let url: string | undefined;
  const show = (image: Blob) => {
    // The card owns the loaded URL until unmount, regardless of scrolling.
    visible.disconnect();
    observer.disconnect();
    url = URL.createObjectURL(image);
    display(url);
  };
  const key = file.fid!;
  function detach() {
    const job = jobs.get(key);
    job?.listeners.delete(show);
    if (job && !job.listeners.size && queue.delete(job)) jobs.delete(key);
  }
  const visible = new IntersectionObserver((entries) => {
    const job = jobs.get(key);
    inView = !!entries.at(-1)?.isIntersecting;
    if (job && job.listeners.has(show)) job.listeners.set(show, inView);
  });
  let inView = false;
  const observer = new IntersectionObserver(
    (entries) => {
      if (disposed || url) return;
      let job = jobs.get(key);
      if (!entries.at(-1)?.isIntersecting) {
        if (job && queue.has(job)) detach();
        return;
      }
      if (!job) {
        job = { file, listeners: new Map() };
        jobs.set(key, job);
        queue.add(job);
      }
      job.listeners.set(show, inView);
      schedule();
    },
    { rootMargin: '320px' },
  );
  visible.observe(element);
  observer.observe(element);
  return () => {
    disposed = true;
    visible.disconnect();
    observer.disconnect();
    detach();
    if (url) URL.revokeObjectURL(url);
  };
}
