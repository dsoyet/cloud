import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  boundary,
  scanRange,
  scanTrack,
  scanTime,
  HlsKeyframeSource,
  UnsupportedScan,
  type Segment,
} from '../lib/hls-keyframes.ts';

test('matches the hls.js time origin, wraps MPEG-TS and rejects mismatched offsets', () => {
  assert.equal(scanTime(301.5, 1.5, 300), 300);
  assert.ok(Math.abs(scanTime(501.493422, 1.483422, 500) - 500.01) < 1e-7);
  assert.ok(Math.abs(scanTime(2, 2 ** 33 / 90000 - 1, 3) - 3) < 1e-6);
  assert.throws(() => scanTime(120, 1, 2));
});
test('uses 128 KiB until enough observations and bounds the adaptive prefix', () => {
  assert.equal(scanRange([]), 131072);
  assert.equal(scanRange([58000, 69000, 97000, 150000]), 262144);
  assert.equal(scanRange([1, 1, 1, 2000000]), 1048576);
});
test('prefix requires a subsequent PES on the same video PID', () => {
  const data = new Uint8Array(188 * 3);
  for (const i of [0, 188, 376])
    data.set([71, 64, i === 188 ? 3 : 2, 16, 0, 0, 1, 224], i);
  assert.equal(boundary(data.subarray(0, 376)), 0);
  assert.equal(boundary(data), 564);
  assert.throws(() => boundary(new Uint8Array(188)), UnsupportedScan);
});
test('released jobs drain within the three slots without requesting another prefix', async (t) => {
  const source = new HlsKeyframeSource();
  const responses: ((r: Response) => void)[] = [];
  t.mock.method(
    globalThis,
    'fetch',
    () => new Promise<Response>((resolve) => responses.push(resolve)),
  );
  let valid = true;
  const segment = {
    url: 'https://115.com/segment.ts',
    byteRange: [],
  } as unknown as Segment;
  const tasks = Array.from({ length: 3 }, () =>
    source.load({ ...segment } as Segment, () => valid),
  );
  valid = false;
  assert.equal(source.active, 3);
  await assert.rejects(
    source.load(segment, () => true),
    /请求冲突/,
  );
  const data = new Uint8Array(131072);
  for (let i = 0; i < data.length; i += 188) data[i] = 71;
  for (const send of responses) send(new Response(data, { status: 206 }));
  await Promise.all(tasks);
  assert.equal(responses.length, 3);
  assert.equal(source.active, 0);
  assert.equal(source.failures, 0);
  source.dispose();
});
test('rejects a full body instead of downloading it as a Range', async (t) => {
  const source = new HlsKeyframeSource();
  let cancelled = false;
  t.mock.method(
    globalThis,
    'fetch',
    async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
      ),
  );
  await assert.rejects(
    source.load(
      {
        url: 'https://115.com/segment.ts',
        byteRange: [],
      } as unknown as Segment,
      () => true,
    ),
    UnsupportedScan,
  );
  assert.ok(cancelled);
  assert.equal(source.active, 0);
  source.dispose();
});

test('scattered read and timestamp failures skip ahead, an outage ends only this hold', async (t) => {
  const { HlsScan } = await import('../lib/hls-scan.ts');
  const fragments = Array.from(
    { length: 50 },
    (_, sn) => ({ sn, start: sn * 32 }) as Segment,
  );
  let tick = () => {},
    now = 0,
    failures = 0;
  const presented: number[] = [];
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldDecoder = Object.getOwnPropertyDescriptor(
    globalThis,
    'VideoDecoder',
  );
  t.after(() => {
    scan.dispose();
    for (const [key, desc] of [
      ['window', oldWindow],
      ['VideoDecoder', oldDecoder],
    ] as const) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  Object.assign(globalThis, {
    window: {
      setInterval(fn: () => void) {
        tick = fn;
        return 1;
      },
      clearInterval() {
        tick = () => {};
      },
    },
    VideoDecoder: class {
      callbacks: VideoDecoderInit;
      constructor(callbacks: VideoDecoderInit) {
        this.callbacks = callbacks;
      }
      configure() {}
      decode(chunk: number) {
        if (chunk === 4) throw new Error('broken packet');
        this.callbacks.output({ close() {} } as VideoFrame);
      }
      async flush() {}
      close() {}
    },
  });
  t.mock.method(performance, 'now', () => now);
  const warnings = t.mock.method(console, 'warn', () => {});
  let offline = false;
  t.mock.method(HlsKeyframeSource.prototype, 'load', async (f: Segment) => {
    if (offline || (Number(f.sn) % 3 === 1 && f.sn !== 4))
      throw new UnsupportedScan('missing packet');
    return {
      first: {
        timestamp: f.start + (f.sn === 5 ? 10 : 0),
        toEncodedVideoChunk: () => f.sn,
      },
      config: { codec: 'avc1' },
      read: { rangeBytes: 131072, receivedBytes: 131072, status: 206 },
    };
  });
  const scan = new HlsScan(fragments, 0, {
    showFrame() {},
    afterDraw(cb: () => void) {
      cb();
    },
  } as unknown as ConstructorParameters<typeof HlsScan>[2]);

  const hold = () =>
    scan.start(
      0,
      1,
      1500,
      undefined,
      (time) => presented.push(time),
      () => failures++,
    );
  async function advance(n: number) {
    for (let i = 0; i < n; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      now += 80;
      tick();
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  hold();
  await advance(26);
  assert.equal(failures, 0);
  assert.ok(presented.at(-1)! > 32 * 20);
  assert.ok(!presented.includes(128) && !presented.includes(160));
  assert.equal(warnings.mock.callCount(), 2);
  offline = true;
  hold();
  await advance(3);
  assert.equal(failures, 1);
  const before = presented.length;
  offline = false;
  hold();
  await advance(6);
  assert.ok(presented.length > before);
  assert.equal(failures, 1);
});

test('only track-wide incompatibility rejects the playlist', () => {
  const encrypted = { byteRange: [], encrypted: true };
  const clear = { byteRange: [], encrypted: false };
  const details = { fragments: [encrypted, clear] };
  const hls = {
    currentLevel: 0,
    levels: [{ details }],
  } as unknown as Parameters<typeof scanTrack>[0];
  assert.equal(scanTrack(hls), details);
  details.fragments = [encrypted, encrypted];
  assert.equal(scanTrack(hls), undefined);
});
