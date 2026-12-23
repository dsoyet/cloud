import type Hls from 'hls.js';
import { BufferSource, EncodedPacketSink, Input, MPEG_TS } from 'mediabunny';
import { mediaUrl } from './playback.ts';

export const scanSettings = {
  slots: 3,
  depth: 8,
  interval: 80,
  step: 32,
} as const;
const KiB = 1024;
export function scanRange(history: readonly number[]) {
  if (history.length < 4) return 128 * KiB;
  const p90 = history.slice().sort((a, b) => a - b)[
    Math.ceil(history.length * 0.9) - 1
  ]!;
  return (
    ([128, 256, 512, 1024].find((k) => k * KiB >= p90 * 1.2 + 4096) ?? 1024) *
    KiB
  );
}

// Like hls.js normalizePts: MPEG-TS PTS wraps at 33 bits (90 kHz).
export function scanTime(raw: number, offset: number, start: number) {
  const wrap = 2 ** 33 / 90000;
  const relative = raw - offset;
  const time = relative + Math.round((start - relative) / wrap) * wrap;
  if (!Number.isFinite(time) || Math.abs(time - start) > 2)
    throw new Error('HLS 时间轴不匹配');
  return Math.max(0, time);
}

export function scanTrack(hls: Hls) {
  const level = hls.levels[hls.currentLevel];
  const details = level?.details;
  if (
    !details ||
    details.live ||
    !details.fragments.length ||
    details.startCC !== details.endCC ||
    details.fragments.every(
      (f) => f.initSegment || f.byteRange.length || f.encrypted,
    ) ||
    (level.videoCodec && !level.videoCodec.startsWith('avc'))
  )
    return;
  return details;
}
type Track = NonNullable<ReturnType<typeof scanTrack>>;
export type Segment = Track['fragments'][number];
export class UnsupportedScan extends Error {}

// Lab 3's short prefix guard: require a second video PES on the same PID.
// Mediabunny then verifies both the key packet and its successor.
export function boundary(a: Uint8Array) {
  let pid = -1;
  for (let i = 0; i + 188 <= a.length; i += 188) {
    if (a[i] !== 71) throw new UnsupportedScan('非 TS 分片');
    if (!(a[i + 1]! & 64) || !(a[i + 3]! & 16)) continue;
    const p = ((a[i + 1]! & 31) << 8) | a[i + 2]!,
      o = i + 4 + (a[i + 3]! & 32 ? 1 + a[i + 4]! : 0);
    if (
      o + 4 > i + 188 ||
      a[o] ||
      a[o + 1] ||
      a[o + 2] !== 1 ||
      (a[o + 3]! & 240) !== 224
    )
      continue;
    if (pid === p) return i + 188;
    if (pid < 0) pid = p;
  }
  return 0;
}
async function extract(bytes: Uint8Array) {
  const edge = boundary(bytes);
  if (!edge) return;
  const input = new Input({
    formats: [MPEG_TS],
    source: new BufferSource(
      bytes.subarray(0, Math.floor(bytes.length / 188) * 188),
    ),
  });
  try {
    const track = await input.getPrimaryVideoTrack();
    const config = await track?.getDecoderConfig();
    if (!track || !config) return;
    if (!config.codec.startsWith('avc')) throw new UnsupportedScan('非 AVC');
    const sink = new EncodedPacketSink(track);
    const first = await sink.getFirstPacket({ verifyKeyPackets: true });
    if (!first || first.type !== 'key') return;
    if (!(await sink.getNextPacket(first, { metadataOnly: true }))) return;
    return { first, config, edge };
  } finally {
    input.dispose();
  }
}
type ReadInfo = { status?: number; rangeBytes: number; receivedBytes: number };
export type Keyframe = NonNullable<Awaited<ReturnType<typeof extract>>> & {
  read: ReadInfo;
};

export function reportScanFailure(
  f: Segment,
  stage: string,
  error: unknown,
  read: ReadInfo,
) {
  const reason =
    error instanceof Error ? error.name + ': ' + error.message : String(error);
  console.warn('[HLS Scan]', {
    stage,
    sn: f.sn,
    time: f.start,
    status: read.status ?? null,
    rangeBytes: read.rangeBytes,
    receivedBytes: read.receivedBytes,
    reason: reason.replace(/https?:\/\/\S+/gi, '[URL]'),
  });
}
export class HlsKeyframeSource {
  private controller = new AbortController();
  private cache = new Map<Segment, Keyframe>();
  private history: number[] = [];
  private bytes = 0;
  private running = new Set<Segment>();
  private transferred: { at: number; n: number }[] = [];
  private supplied: number[] = [];
  failures = 0;
  hits = 0;
  misses = 0;
  get active() {
    return this.running.size;
  }
  busy(f: Segment) {
    return this.running.has(f);
  }
  has(f: Segment) {
    return this.cache.has(f);
  }
  discard(f: Segment) {
    const sample = this.cache.get(f);
    if (sample) {
      this.bytes -= sample.first.byteLength;
      this.cache.delete(f);
    }
  }
  take(f: Segment) {
    const sample = this.cache.get(f);
    if (sample) {
      this.cache.delete(f);
      this.cache.set(f, sample);
      this.hits++;
    }
    return sample;
  }
  stats() {
    const since = performance.now() - 1000;
    return {
      mbps:
        (this.transferred
          .filter((x) => x.at > since)
          .reduce((n, x) => n + x.n, 0) *
          8) /
        1e6,
      fps: this.supplied.filter((t) => t > since).length,
      hitRate: this.hits / Math.max(1, this.hits + this.misses),
    };
  }
  async load(f: Segment, valid: () => boolean) {
    if (this.running.size >= scanSettings.slots || this.busy(f))
      throw new Error('请求冲突');
    this.running.add(f);
    this.misses++;
    const signal = AbortSignal.any([
      this.controller.signal,
      AbortSignal.timeout(14000),
    ]);
    let bytes = new Uint8Array(scanRange(this.history));
    let from = 0;
    const read: ReadInfo = { rangeBytes: 0, receivedBytes: 0 };
    let stage = 'segment';
    try {
      const url = mediaUrl(f.url);
      if (f.gap) throw new UnsupportedScan('清单标记分片缺失');
      if (!url) throw new UnsupportedScan('无效分片地址');
      if (f.initSegment) throw new UnsupportedScan('需要初始化分片');
      if (f.byteRange.length) throw new UnsupportedScan('清单已指定字节范围');
      if (f.encrypted) throw new UnsupportedScan('加密分片');
      for (let end = bytes.length; end <= 1024 * KiB && valid(); end *= 2) {
        if (end > bytes.length) {
          const expanded = new Uint8Array(end);
          expanded.set(bytes);
          bytes = expanded;
        }
        stage = 'range';
        read.status = undefined;
        read.rangeBytes = end - from;
        const r = await fetch(url, {
          headers: { Range: 'bytes=' + from + '-' + (end - 1) },
          signal,
          credentials: 'same-origin',
          cache: 'no-store',
        });
        read.status = r.status;
        const cr = r.headers.get('content-range');
        if (
          r.status !== 206 ||
          (cr && !cr.startsWith('bytes ' + from + '-')) ||
          !r.body
        ) {
          await r.body?.cancel();
          throw new UnsupportedScan('Range 不可用');
        }
        // A release or reversal does not abort an already issued 206.
        const reader = r.body.getReader();
        let pos = from;
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            if (pos + value.length > end) {
              await reader.cancel();
              throw new UnsupportedScan('Range 越界');
            }
            bytes.set(value, pos);
            pos += value.length;
            read.receivedBytes = pos;
          }
        } finally {
          reader.releaseLock();
        }
        const at = performance.now();
        this.transferred = this.transferred.filter((x) => x.at > at - 1000);
        this.transferred.push({ at, n: pos - from });
        stage = 'extract';
        const packet = await extract(bytes.subarray(0, pos));
        if (this.controller.signal.aborted) return;
        if (packet) {
          const result = { ...packet, read };
          this.history.push(Math.max(result.first.byteLength, result.edge));
          if (this.history.length > 20) this.history.shift();
          this.cache.set(f, result);
          this.bytes += result.first.byteLength;
          while (this.bytes > 12 * 1024 * KiB || this.cache.size > 48) {
            const oldest = this.cache.keys().next().value!;
            this.bytes -= this.cache.get(oldest)!.first.byteLength;
            this.cache.delete(oldest);
          }
          if (valid()) {
            const now = performance.now();
            this.supplied = this.supplied.filter((t) => t > now - 1000);
            this.supplied.push(now);
            return result;
          }
          return;
        }
        if (pos < end) break;
        from = pos;
      }
      if (valid()) throw new UnsupportedScan('无法读取完整关键帧');
    } catch (e) {
      if (!this.controller.signal.aborted && valid()) {
        this.failures++;
        reportScanFailure(f, stage, e, read);
      }
      throw e;
    } finally {
      this.running.delete(f);
    }
  }
  dispose() {
    this.controller.abort();
    this.cache.clear();
    this.bytes = 0;
  }
}
