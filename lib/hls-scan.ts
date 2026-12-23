import type { mountScene } from './scene';
import {
  HlsKeyframeSource,
  scanSettings,
  scanTime,
  reportScanFailure,
  type Keyframe,
  type Segment,
} from './hls-keyframes.ts';
type Scene = ReturnType<typeof mountScene>;
type Job = { k: number; target: number; fragment: Segment };
type Ready = Job & { sample: Keyframe };

export class HlsScan {
  private source = new HlsKeyframeSource();
  private decoder?: VideoDecoder;
  private output?: VideoFrame;
  private codec = '';
  private timer?: number;
  private generation = 0;
  private decoding = false;
  private disposed = false;
  private pending = 0;
  private buffered = 0;
  private drawn: number[] = [];
  private drawFailures = 0;
  private decoderError?: DOMException;
  readonly fragments: Segment[];
  readonly offset: number;
  private scene: Scene;
  constructor(fragments: Segment[], offset: number, scene: Scene) {
    this.fragments = fragments;
    this.offset = offset;
    this.scene = scene;
  }
  get stats() {
    const source = this.source;
    return {
      ...source.stats(),
      active: source.active,
      buffered: this.buffered,
      draining: Math.max(0, source.active - this.pending),
      failures: source.failures + this.drawFailures,
      drawn: this.drawn.filter((t) => t > performance.now() - 1000).length,
    };
  }
  cancel() {
    this.generation++;
    window.clearInterval(this.timer);
    this.pending = this.buffered = 0;
  }
  dispose() {
    this.cancel();
    this.disposed = true;
    this.source.dispose();
    this.output?.close();
    this.output = undefined;
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
  }
  private async decode({ first, config }: Keyframe) {
    const codec = JSON.stringify(config);
    if (
      !this.decoder ||
      codec !== this.codec ||
      this.decoder.state === 'closed'
    ) {
      if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
      this.decoder = new VideoDecoder({
        output: (frame) => {
          this.output?.close();
          if (this.disposed) frame.close();
          else this.output = frame;
        },
        error: (error) => {
          this.decoderError = error;
        },
      });
      this.decoder.configure({
        ...config,
        hardwareAcceleration: 'prefer-hardware',
        optimizeForLatency: true,
      });
      this.codec = codec;
    }
    this.decoderError = undefined;
    this.decoder.decode(first.toEncodedVideoChunk());
    await this.decoder.flush();
    const out = this.output;
    this.output = undefined;
    if (!out) throw new Error('解码器未输出视频帧');
    return out;
  }

  start(
    anchor: number,
    sign: number,
    duration: number,
    previous: number | undefined,
    present: (time: number, target: number) => void,
    failed: () => void,
  ) {
    this.cancel();
    const id = this.generation,
      valid = () => this.generation === id;
    const { interval, depth, slots } = scanSettings,
      step = scanSettings.step * sign;
    const ready = new Map<number, Ready>(),
      seen = new Set<Segment>();
    const source = this.source,
      start = performance.now();
    let next = 1,
      floor = 0,
      nextDraw = 0,
      // Streaks belong to this key hold. Prefetch success cannot mask
      // consecutive decode errors, nor can cached draws mask a network outage.
      readStreak = 0,
      drawStreak = 0,
      last = previous;
    const fail = () => {
      if (valid()) {
        this.cancel();
        failed();
      }
    };
    const enqueue = (job: Job, sample: Keyframe) => {
      if (!valid() || job.k <= floor) return;
      ready.set(job.k, { ...job, sample });
      this.buffered = ready.size;
    };
    const load = async (job: Job) => {
      this.pending++;
      try {
        const sample = await source.load(
          job.fragment,
          () => valid() && job.k > floor,
        );
        if (!valid()) return;
        if (sample) {
          readStreak = 0;
          enqueue(job, sample);
        }
      } catch {
        if (valid() && job.k > floor && ++readStreak >= 3) fail();
      } finally {
        if (valid()) this.pending--;
      }
    };
    const find = (target: number) =>
      this.fragments.findLast((f) => f.start <= target);
    // Lab 3: keep older in-flight requests in the global slot budget. A slow
    // response may populate the LRU but cannot overwrite a newer display.
    const fill = (t: number) => {
      const due = 1 + Math.floor(t / interval);
      if (!ready.size && source.active >= slots) next = Math.max(next, due);
      const limit = due + depth;
      while (valid() && next <= limit && this.pending + ready.size < depth) {
        const k = next,
          target = Math.min(duration - 0.05, Math.max(0, anchor + k * step));
        const fragment = find(target);
        if (!fragment || seen.has(fragment)) {
          next++;
          continue;
        }
        if (source.busy(fragment)) break;
        if (!source.has(fragment)) {
          let hit = 0;
          for (let q = k + 1; q <= Math.min(limit, k + depth); q++) {
            const time = anchor + q * step;
            if (time < 0 || time >= duration) break;
            const candidate = find(time);
            if (candidate && source.has(candidate) && !seen.has(candidate)) {
              hit = q;
              break;
            }
          }
          if (hit) {
            next = hit;
            continue;
          }
          if (source.active >= slots) break;
        }
        next++;
        seen.add(fragment);
        const job = { fragment, k, target };
        const sample = source.take(fragment);
        if (sample) enqueue(job, sample);
        else void load(job);
      }
    };
    const draw = async (j: Ready) => {
      this.decoding = true;
      floor = j.k;
      for (const k of ready.keys()) if (k <= floor) ready.delete(k);
      this.buffered = ready.size;
      let stage = 'timestamp';
      try {
        const time = scanTime(
          j.sample.first.timestamp,
          this.offset,
          j.fragment.start,
        );
        if (last !== undefined && (time - last) * sign <= 0) return;
        stage = 'decode';
        const frame = await this.decode(j.sample);
        stage = 'render';
        try {
          if (!valid()) return;
          this.scene.showFrame(frame);
        } finally {
          frame.close();
        }
        await new Promise<void>((resolve) => this.scene.afterDraw(resolve));
        if (!valid()) return;
        const now = performance.now();
        last = time;
        this.drawn = this.drawn.filter((t) => t > now - 1000);
        this.drawn.push(now);
        nextDraw = Math.max(nextDraw, now - start + interval * 0.7);
        drawStreak = 0;
        present(time, j.target);
      } catch (error) {
        const reason =
          stage === 'decode' ? (this.decoderError ?? error) : error;
        if (stage === 'decode') {
          if (this.decoder && this.decoder.state !== 'closed')
            this.decoder.close();
          this.decoder = undefined;
          this.output?.close();
          this.output = undefined;
        }
        if (!valid()) return;
        this.drawFailures++;
        if (stage !== 'render') source.discard(j.fragment);
        reportScanFailure(j.fragment, stage, reason, j.sample.read);
        if (++drawStreak >= 3) fail();
      } finally {
        this.decoding = false;
      }
    };
    const tick = () => {
      if (!valid()) return;
      const t = performance.now() - start;
      fill(t);
      if (this.decoding || t < nextDraw) return;
      const j = [...ready.values()].sort((a, b) => a.k - b.k)[0];
      if (
        j &&
        (last === undefined ||
          j.k <= Math.floor(t / interval) + 2 ||
          !this.pending)
      ) {
        nextDraw =
          last === undefined
            ? t + interval
            : Math.max(t + interval * 0.85, nextDraw + interval);
        void draw(j);
      }
    };
    this.timer = window.setInterval(tick, 5);
    tick();
  }
}
