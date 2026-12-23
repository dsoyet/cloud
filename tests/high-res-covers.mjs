import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';

const dir = await mkdtemp(join(tmpdir(), 'cloud115-covers-'));
const extension = resolve('.output/chrome-mv3');
let context;
try {
  const clips = [];
  for (const [name, size, codec] of [
    ['flat', '1920x1080', 'libx264'],
    ['darkVR', '1280x640', 'libx264'],
    ['blank', '640x360', 'libx264'],
    ['4k', '4096x2048', 'libx264'],
    ['8k', '8192x4096', 'libx265'],
  ]) {
    const single = name === '4k' || name === '8k';
    const source =
      name === 'blank'
        ? 'color=black:s=640x360:r=1,drawbox=color=gray:t=fill:enable=gte(t\\,5)'
        : name === 'darkVR'
          ? 'testsrc2=size=1280x640:rate=1,drawbox=w=640:h=640:color=black:t=fill:enable=lt(t\\,7)'
          : name === 'flat'
            ? 'testsrc2=size=1920x1080:rate=1,drawbox=color=black:t=fill:enable=lt(t\\,5)'
            : name === '4k'
              ? 'color=blue:s=4096x2048:r=1,drawbox=x=0:y=400:w=1024:h=624:c=red:t=fill,drawbox=x=1024:y=400:w=1024:h=624:c=lime:t=fill,drawbox=x=0:y=1024:w=1024:h=1024:c=yellow:t=fill,drawbox=x=1024:y=1024:w=1024:h=1024:c=white:t=fill'
              : 'testsrc2=size=' + size + ':rate=1';
    const path = join(dir, name + '.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        source,
        '-frames:v',
        single ? '1' : '10',
        ...(single ? [] : ['-g', '1']),
        ...(name === '8k' ? ['-vf', 'noise=alls=12:allf=u'] : []),
        '-c:v',
        codec,
        '-preset',
        'ultrafast',
        '-crf',
        '12',
        ...(name === '8k'
          ? ['-tag:v', 'hvc1', '-x265-params', 'pools=4:log-level=error']
          : []),
        path,
      ],
      { timeout: 30000 },
    );
    clips.push(path);
  }
  context = await chromium.launchPersistentContext('', {
    headless: false,
    executablePath:
      process.env.CLOUD115_BROWSER ||
      join(process.env.LOCALAPPDATA, '115Chrome/Application/115chrome.exe'),
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--load-extension=' + extension,
      '--disable-extensions-except=' + extension,
      '--disable-backgrounding-occluded-windows',
      '--headless=new',
      '--disable-features=CalculateNativeWinOcclusion',
    ],
  });
  context.setDefaultTimeout(25000);
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent('serviceworker'));
  const page = context.pages()[0];
  page.on('pageerror', (e) => console.error(e.message));
  await page.goto(new URL('local.html', worker.url()).href);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.bringToFront();
  await page.evaluate(() => {
    window.counts = {
      contexts: 0,
      draws: 0,
      deleted: 0,
      decodes: 0,
      closed: 0,
      frames: 0,
      released: 0,
    };
    const context = OffscreenCanvas.prototype.getContext;
    OffscreenCanvas.prototype.getContext = function (type, ...args) {
      if (type === 'webgl2') window.counts.contexts++;
      return context.call(this, type, ...args);
    };
    for (const [proto, name, key] of [
      [WebGL2RenderingContext.prototype, 'drawElements', 'draws'],
      [WebGL2RenderingContext.prototype, 'deleteTexture', 'deleted'],
      [VideoDecoder.prototype, 'decode', 'decodes'],
      [VideoDecoder.prototype, 'close', 'closed'],
      [VideoFrame.prototype, 'close', 'released'],
    ]) {
      const original = proto[name];
      proto[name] = function (...args) {
        window.counts[key]++;
        return original.apply(this, args);
      };
    }
    const Decoder = VideoDecoder;
    window.VideoDecoder = class extends Decoder {
      constructor(init) {
        super({
          ...init,
          output: (frame) => {
            window.counts.frames++;
            init.output(frame);
          },
        });
      }
    };
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    document.body.append(input);
  });
  await page.locator('input[type=file]').setInputFiles(clips);
  await page.evaluate(async () => {
    const fs = await navigator.storage.getDirectory();
    const root = await fs.getDirectoryHandle('fixtures', { create: true });
    for (const file of document.querySelector('input[type=file]').files) {
      const folder = await root.getDirectoryHandle(file.name.split('.')[0], {
        create: true,
      });
      const handle = await folder.getFileHandle(file.name, { create: true });
      const writer = await handle.createWritable();
      await writer.write(file);
      await writer.close();
    }
    window.showDirectoryPicker = async () => root;
    window.request = (req) =>
      new Promise((resolve, reject) => {
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
  });
  await page.getByText('＋ 添加本地目录').dispatchEvent('click');
  const open = (name) =>
    page.locator('.explorer-card[title="' + name + '"]').dispatchEvent('click');
  await open('fixtures');
  await page.locator('[title="4k"]').waitFor();
  await page.evaluate(async () => {
    const mounts = await window.request(indexedDB.open('explorer-mounts'));
    const [mount] = await window.request(
      mounts.transaction('roots').objectStore('roots').getAll(),
    );
    mounts.close();
    const oldCanvas = new OffscreenCanvas(320, 160);
    oldCanvas.getContext('2d').fillRect(0, 0, 320, 160);
    const image = await oldCanvas.convertToBlob({
      type: 'image/webp',
    });
    const rows = [{ fid: '42', image, inserted: 1 }];
    for (const name of ['4k', '8k']) {
      const folder = await mount.handle.getDirectoryHandle(name);
      const file = await (await folder.getFileHandle(name + '.mp4')).getFile();
      rows.push({
        fid: mount.cid + '/' + name + '/' + file.name,
        size: file.size,
        lastModified: file.lastModified,
        version: name === '8k' ? 2 : undefined,
        inserted: 2,
        image,
      });
    }
    const req = indexedDB.open('explorer-cover-cache', 2);
    req.onupgradeneeded = () => {
      const covers = req.result.createObjectStore('covers', { keyPath: 'fid' });
      covers.createIndex('inserted', 'inserted');
      for (const row of rows) covers.put(row);
      req.result
        .createObjectStore('totals')
        .put(image.size * rows.length, 'bytes');
    };
    (await window.request(req)).close();
    window.inspect = async () => {
      const db = await window.request(indexedDB.open('explorer-cover-cache'));
      const rows = await window.request(
        db.transaction('covers').objectStore('covers').getAll(),
      );
      db.close();
      return Promise.all(
        rows.map(async (row) => {
          const bmp = await createImageBitmap(row.image);
          const data = [
            row.fid.split('/').at(-1),
            bmp.width,
            bmp.height,
            row.image.type,
            row.version ?? 0,
            row.image.size,
            row.inserted,
          ];
          bmp.close();
          return data;
        }),
      );
    };
  });
  const inspect = () => page.evaluate(() => window.inspect());
  const image = page.locator('.explorer-card img');
  const back = () =>
    page
      .locator('.explorer-breadcrumb button[title="fixtures"]')
      .dispatchEvent('click');
  const initial = await inspect();
  await open('4k');
  await image.waitFor();
  const first = await inspect();
  assert.deepEqual(first[0], initial[0]);
  assert.deepEqual(first[1].slice(0, 5), [
    '4k.mp4',
    2048,
    1152,
    'image/webp',
    3,
  ]);
  assert.deepEqual(first[2], initial[2]);
  async function pixels() {
    return page
      .locator('.explorer-card img')
      .first()
      .evaluate(async (img) => {
        await img.decode();
        const canvas = new OffscreenCanvas(100, 100);
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, 100, 100);
        return [
          [20, 20],
          [80, 20],
          [20, 80],
          [80, 80],
          [50, 5],
        ].map(([x, y]) =>
          Array.from(ctx.getImageData(x, y, 1, 1).data).slice(0, 3),
        );
      });
  }
  const corners = await pixels();
  console.log('Projected samples', corners);
  const [[r, g, b], [r2, g2, b2], [r3, g3, b3], [r4, g4, b4], edge] = corners;
  assert.ok(r > 180 && g < 60 && b < 60);
  assert.ok(g2 > 180 && r2 < 60 && b2 < 60);
  assert.ok(r3 > 180 && g3 > 180 && b3 < 60);
  assert.ok(r4 > 180 && g4 > 180 && b4 > 180);
  assert.ok(edge[2] < 60, 'vertical FOV excludes top outer band');
  await back();
  await open('8k');
  await image.waitFor().catch(async (e) => {
    console.log(await page.evaluate(() => window.counts));
    throw e;
  });
  const second = await inspect();
  const afterProjection = await page.evaluate(() => window.counts);
  assert.deepEqual(second[2].slice(0, 5), [
    '8k.mp4',
    4096,
    2304,
    'image/webp',
    3,
  ]);
  assert.deepEqual(second[0], initial[0]);
  console.log(
    'WebP',
    second.slice(1).map((row) => row.slice(0, 6)),
  );
  await back();
  await open('4k');
  await image.waitFor();
  assert.deepEqual(await inspect(), second);
  const cached = await page.evaluate(() => window.counts);
  assert.deepEqual(cached, afterProjection);
  assert.equal(cached.contexts, 1);
  assert.equal(cached.draws, 2);
  assert.equal(cached.deleted, 2);
  assert.equal(cached.decodes, 2);
  assert.equal(cached.frames, cached.released);
  assert.equal(cached.closed, 2);

  await page.evaluate(async () => {
    const db = await window.request(indexedDB.open('explorer-cover-cache'));
    const tx = db.transaction(['covers', 'access'], 'readwrite');
    const covers = tx.objectStore('covers');
    const rows = await window.request(covers.getAll());
    const access = tx.objectStore('access');
    // The most recently opened 4K cover should outlive the newer 8K cover.
    const row = rows[1];
    covers.put({ ...row, fid: '1', version: undefined });
    access.put({ fid: '1', at: 0, bytes: row.image.size });
    db.close();
    Object.defineProperty(navigator.storage, 'estimate', {
      value: async () => ({ quota: 1e9, usage: 9.9e8 }),
      configurable: true,
    });
  });
  await back();
  await page.evaluate(async () => {
    const fs = await navigator.storage.getDirectory();
    const root = await fs.getDirectoryHandle('fixtures');
    const folder = await root.getDirectoryHandle('4k');
    const file = await (await folder.getFileHandle('4k.mp4')).getFile();
    const writer = await (
      await folder.getFileHandle('extra.mp4', { create: true })
    ).createWritable();
    await writer.write(file);
    await writer.close();
  });
  await open('4k');
  await image.nth(1).waitFor();
  assert.deepEqual(
    (await inspect()).map((r) => r[0]),
    ['42', '4k.mp4', 'extra.mp4', '8k.mp4'],
  );
  await back();
  await page.evaluate(async () => {
    delete navigator.storage.estimate;
    const put = IDBObjectStore.prototype.put;
    window.retries = 0;
    IDBObjectStore.prototype.put = function (...args) {
      if (
        this.name === 'covers' &&
        args[0].fid.endsWith('retry.mp4') &&
        window.retries++ === 0
      )
        throw new DOMException('full', 'QuotaExceededError');
      return put.apply(this, args);
    };
    const root = await (
      await navigator.storage.getDirectory()
    ).getDirectoryHandle('fixtures');
    const folder = await root.getDirectoryHandle('4k');
    const writer = await (
      await folder.getFileHandle('retry.mp4', { create: true })
    ).createWritable();
    await writer.write(await (await folder.getFileHandle('4k.mp4')).getFile());
    await writer.close();
  });
  await open('4k');
  await image.nth(2).waitFor();
  assert.equal(await page.evaluate(() => window.retries), 2);
  assert.deepEqual(
    (await inspect()).map((r) => r[0]),
    ['4k.mp4', 'extra.mp4', 'retry.mp4'],
  );
  await back();
  for (const [name, width, height, attempts] of [
    ['flat', 1920, 1080, 2],
    ['darkVR', 640, 360, 3],
    ['blank', 640, 360, 5],
  ]) {
    const before = await page.evaluate(() => window.counts);
    await open(name);
    await image.waitFor();
    const rows = await inspect();
    const row = rows.find((r) => r[0] === name + '.mp4');
    assert.deepEqual(row.slice(1, 5), [width, height, 'image/webp', 3]);
    const samples = await pixels();
    if (name !== 'blank') assert.ok(samples.flat().some((v) => v > 100));
    else assert.ok(samples[0][0] > 90, 'fallback selects grey over black');
    const after = await page.evaluate(() => window.counts);
    assert.equal(after.decodes - before.decodes, attempts);
    assert.equal(after.draws - before.draws, name === 'darkVR' ? 3 : 0);
    assert.equal(after.contexts, 1);
    assert.equal(after.draws, after.deleted);
    assert.equal(after.frames, after.released);
    assert.equal(after.decodes, after.closed);
    console.log(name, row.slice(1, 3), attempts, 'attempts');
    await back();
  }
  console.log(
    'PASS lazy migration, 115 retention, hit, quota pressure, LRU retry',
  );
} finally {
  await context?.close();
  await rm(dir, { recursive: true, force: true });
}
