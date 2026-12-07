import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { chromium } from 'playwright';

const executable =
  process.env.CLOUD115_BROWSER ||
  join(
    process.env.LOCALAPPDATA ?? '',
    '115Chrome',
    'Application',
    '115chrome.exe',
  );
const extension = resolve('.output', 'chrome-mv3');
const manifest = JSON.parse(
  await readFile(join(extension, 'manifest.json'), 'utf8'),
);
assert.equal(manifest.manifest_version, 3);
assert.deepEqual(manifest.permissions, ['storage']);
assert.deepEqual(manifest.host_permissions, [
  'https://webapi.115.com/*',
  'https://cdnimg.115.com/*',
  'https://cdnuni.115.com/*',
  'https://cdnfhnfdfs.115.com/*',
  'https://cdnfhnfile.115cdn.net/*',
]);
assert.equal(manifest.content_scripts[0].world, 'ISOLATED');
assert.equal(manifest.content_scripts[0].all_frames, true);

const profile = await mkdtemp(join(tmpdir(), 'Cloud115-solid-smoke-'));
const child = spawn(
  executable,
  [
    '--user-data-dir=' + profile,
    '--load-extension=' + extension,
    '--remote-debugging-address=127.0.0.1',
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--app=about:blank',
  ],
  { stdio: 'ignore' },
);

let b;
let cdp;
try {
  await once(child, 'spawn');
  let port;
  for (let i = 0; i < 60; i++) {
    port = Number(
      (
        await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(
          () => '',
        )
      ).split(/\r?\n/, 1)[0],
    );
    if (port) break;
    await setTimeout(200);
  }
  assert.ok(port, 'CDP loopback startup');
  const endpoint = 'http://127.0.0.1:' + port;
  assert.match(
    (await fetch(endpoint + '/json/version').then((r) => r.json())).Browser,
    /Chrome\//,
  );
  b = await chromium.connectOverCDP(endpoint);
  const context = b.contexts()[0];
  context.setDefaultTimeout(12000);
  cdp = await b.newBrowserCDPSession();
  const page = context.pages()[0];
  assert.ok(page);
  const appWindow = await context.newCDPSession(page);
  assert.ok((await appWindow.send('Browser.getWindowForTarget')).windowId);
  let clipBuffer;
  await context.route(
    /^https?:\/\/(?:115\.com|cdnimg\.115\.com|example\.test)\//,
    (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/media/fixture.webm' && clipBuffer) {
        return route.fulfill({ body: clipBuffer, contentType: 'video/webm' });
      }
      if (
        url.pathname === '/storage/allfiles' ||
        url.pathname === '/unmatched' ||
        url.pathname.startsWith('/players/video/')
      ) {
        const frames = url.searchParams.has('outer')
          ? '<iframe src="/storage/allfiles?cid=2"></iframe><iframe src="https://example.test/unmatched"></iframe>'
          : '';
        return route.fulfill({
          body:
            '<!doctype html><meta charset=utf-8><button id="upload" onclick="this.dataset.clicked=1">原生上传</button>' +
            frames,
          contentType: 'text/html; charset=utf-8',
        });
      }
      return route.fulfill({ status: 204 });
    },
  );

  async function stubLibrary(worker) {
    return worker.evaluate(() => {
      const original = globalThis.fetch;
      globalThis.playerFixtureRequests = [];
      globalThis.fetch = async (input, opts) => {
        const url = new URL(String(input));
        if (url.origin !== 'https://webapi.115.com')
          return original(input, opts);
        if (url.pathname === '/files/cover')
          return Response.json({ state: true });
        if (url.pathname === '/files/video') {
          const code = url.searchParams.get('pickcode');
          globalThis.playerFixtureRequests.push(code);
          return Response.json(
            code === 'ClipBlocked'
              ? { state: false, code: 911 }
              : {
                  state: true,
                  video_url: 'https://115.com/media/fixture.webm',
                  file_name: code === 'ClipNext' ? '测试视频 2' : '测试视频',
                  parent_id: '2',
                },
          );
        }
        const cid = url.searchParams.get('cid');
        const offset = url.searchParams.get('offset');
        const path = [
          { cid: '0', name: '根目录' },
          ...(cid === '0' ? [] : [{ cid, name: '当前目录' }]),
        ];
        const clip = {
          fid: '20',
          n: '测试视频',
          pc: 'Clip123',
          iv: '1',
          ec: 0,
        };
        const data =
          cid === '2'
            ? [
                clip,
                { ...clip, fid: '21', n: '测试视频 2', pc: 'ClipNext' },
                { ...clip, fid: '22', n: '需官方播放', pc: 'ClipBlocked' },
              ]
            : offset === '100'
              ? [clip]
              : [
                  { cid: '2', n: '样本目录' },
                  { n: '过滤项.txt', fid: '30' },
                  clip,
                ];
        return Response.json({
          state: true,
          count: cid === '0' ? 120 : data.length,
          data,
          path,
        });
      };
      return globalThis.chrome.runtime.getManifest().name;
    });
  }

  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker'));
  assert.equal(await stubLibrary(worker), 'Cloud115');
  await page.goto('https://115.com/storage/allfiles?outer=1');
  const host = page.locator('cloud115-explorer');
  const grid = host.locator('[data-explorer-grid]');
  await grid.waitFor();
  assert.equal(await grid.locator('button').count(), 2);
  assert.equal(
    await host
      .locator('#explorer-root')
      .evaluate((el) => getComputedStyle(el).display),
    'flex',
  );
  const toolbar = host.locator('.explorer-toolbar');
  const app = host.locator('#explorer-root');
  const toggleTheme = toolbar.getByRole('button', { name: '深色主题' });
  const toolbarLayout = () =>
    toolbar.evaluate((el) => {
      const [path, actions] = el.children;
      const center = (node) => {
        const box = node.getBoundingClientRect();
        return box.top + box.height / 2;
      };
      return {
        sameRow: Math.abs(center(path) - center(actions)) < 2,
        scrollable: el.scrollWidth > el.clientWidth,
      };
    });
  assert.equal(await app.getAttribute('data-theme'), 'light');
  assert.equal((await toolbarLayout()).sameRow, true);
  await toggleTheme.click();
  assert.equal(await toggleTheme.getAttribute('aria-pressed'), 'true');
  assert.equal(
    await app.evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(17, 21, 28)',
  );
  assert.equal(
    await grid
      .locator('button')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(28, 35, 46)',
  );
  await appWindow.send('Emulation.setDeviceMetricsOverride', {
    width: 360,
    height: 700,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const narrow = await toolbarLayout();
  assert.deepEqual(narrow, { sameRow: true, scrollable: true });
  await appWindow.send('Emulation.clearDeviceMetricsOverride');
  await page
    .frameLocator('iframe[src="/storage/allfiles?cid=2"]')
    .locator('[data-explorer-grid]')
    .waitFor();
  await page
    .frameLocator('iframe[src="https://example.test/unmatched"]')
    .locator('#upload')
    .waitFor();
  assert.equal(
    await page
      .frameLocator('iframe[src="https://example.test/unmatched"]')
      .locator('cloud115-explorer')
      .count(),
    0,
  );

  await host.getByRole('slider').fill('8');
  await host.getByRole('button', { name: /下一页/ }).click();
  await grid.locator('button').first().waitFor();
  assert.equal(await grid.locator('button').count(), 1);
  await host.getByRole('button', { name: /上一页/ }).click();
  await grid.getByRole('button', { name: '样本目录' }).waitFor();
  const rootFolder = toolbar.getByRole('button', {
    name: '根目录',
    exact: true,
  });
  assert.equal(
    await toolbar.getByRole('button', { name: '目录树', exact: true }).count(),
    0,
  );
  assert.equal(await rootFolder.getAttribute('aria-haspopup'), 'dialog');
  await rootFolder.click();
  const tree = host.getByRole('dialog', { name: '目录树' });
  assert.equal(await rootFolder.getAttribute('aria-expanded'), 'true');
  assert.equal(
    await tree.evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(28, 35, 46)',
  );
  await tree.getByRole('button', { name: '📁 样本目录', exact: true }).click();
  const videoCard = grid.locator('button[title="测试视频"]');
  await videoCard.waitFor();
  await rootFolder.click();
  await tree.getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await rootFolder.getAttribute('aria-expanded'), 'false');
  assert.equal(await videoCard.isVisible(), true);
  assert.equal(await grid.getByRole('button', { name: '样本目录' }).count(), 0);
  assert.equal(await host.getByRole('slider').inputValue(), '8');
  await page.keyboard.press('f');
  await host.getByRole('dialog', { name: '全屏缩略图' }).waitFor();
  await host.getByRole('button', { name: '退出全屏' }).click();

  const fileListUrl = page.url();
  const windowCount = context.pages().length;
  clipBuffer = Buffer.from(
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 90;
      const ctx = canvas.getContext('2d');
      const capture = canvas.captureStream(12);
      const recorder = new MediaRecorder(capture, {
        mimeType: 'video/webm;codecs=vp8',
      });
      const chunks = [];
      recorder.ondataavailable = (event) => chunks.push(event.data);
      const finished = new Promise((resolve) => {
        recorder.onstop = resolve;
      });
      recorder.start();
      for (let frame = 0; frame < 10; frame++) {
        ctx.fillStyle = frame % 2 ? '#204a75' : '#152541';
        ctx.fillRect(0, 0, 160, 90);
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      recorder.stop();
      await finished;
      capture.getTracks().forEach((track) => track.stop());
      return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
    }),
  );
  assert.ok(clipBuffer.length > 100);
  const legacy = host.getByRole('dialog', { name: 'Explorer 播放器' });
  const canvas = legacy.locator('canvas');
  await videoCard.click();
  await canvas.locator('xpath=self::*[@data-mode="2d"]').waitFor();
  const media = legacy.locator('video');
  assert.equal(await media.evaluate((el) => el.videoWidth), 160);
  async function assertRenderedVideo() {
    // Decoding can succeed while the Babylon canvas stays black. Inspect its rendered pixels.
    let pixel = [0, 0, 0];
    for (let attempt = 0; attempt < 8; attempt++) {
      const screenshot = await canvas.screenshot();
      pixel = await page.evaluate(async (data) => {
        const frame = new Image();
        frame.src = 'data:image/png;base64,' + data;
        await frame.decode();
        const probe = document.createElement('canvas');
        probe.width = probe.height = 1;
        const context = probe.getContext('2d');
        context.drawImage(
          frame,
          Math.floor(frame.width / 2),
          Math.floor(frame.height / 2),
          1,
          1,
          0,
          0,
          1,
          1,
        );
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
      }, screenshot.toString('base64'));
      if (pixel[2] > 35 && pixel[2] > pixel[0]) return;
      await setTimeout(100);
    }
    assert.fail(
      'Expected the blue video frame on the canvas, got RGB ' + pixel.join(','),
    );
  }
  await assertRenderedVideo();
  assert.equal(await media.evaluate((el) => el.muted), true);
  assert.equal(await media.evaluate((el) => el.loop), false);
  await canvas.press('m');
  assert.equal(await media.evaluate((el) => el.muted), false);
  await canvas.press('v');
  assert.equal(await canvas.getAttribute('data-mode'), 'sbs');
  await assertRenderedVideo();
  await canvas.press('ArrowDown');
  await legacy.getByRole('status').filter({ hasText: '2/3' }).waitFor();
  await canvas.press('q');
  await legacy.waitFor({ state: 'detached' });
  await videoCard.waitFor();
  await videoCard.click();
  await canvas.locator('xpath=self::*[@data-mode="2d"]').waitFor();
  await media.evaluate((el) => el.pause());
  await canvas.press('a');
  await legacy
    .getByRole('status')
    .filter({ hasText: '自动连播: ON' })
    .waitFor();
  const switches = await worker.evaluate(
    () =>
      globalThis.playerFixtureRequests.filter((code) => code === 'ClipNext')
        .length,
  );
  await media.evaluate((el) => el.dispatchEvent(new Event('ended')));
  await worker.evaluate(async (previous) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      if (
        globalThis.playerFixtureRequests.filter((code) => code === 'ClipNext')
          .length > previous
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Automatic playback did not request the next video');
  }, switches);
  await canvas.press('Escape');
  await legacy.waitFor({ state: 'detached' });
  assert.equal(context.pages().length, windowCount);
  assert.equal(page.url(), fileListUrl);

  const player = host.getByRole('dialog', { name: '115 官方播放器' });
  const frame = player.frameLocator('iframe[title="115 视频播放"]');
  const playerPath = 'https://115.com/players/video/ClipBlocked';
  const blocked = grid.locator('button[title="需官方播放"]');
  await blocked.click();
  await legacy.getByRole('button', { name: '用 115 官方播放器打开' }).click();
  await player.waitFor();
  assert.equal(await player.locator('iframe').getAttribute('src'), playerPath);
  await frame.locator('body').waitFor();
  assert.equal(
    await frame.locator('body').evaluate(() => location.href),
    playerPath,
  );
  assert.equal(await frame.locator('cloud115-explorer').count(), 0);
  assert.equal(context.pages().length, windowCount);
  assert.equal(page.url(), fileListUrl);
  await frame.locator('body').press('Escape');
  await player.waitFor({ state: 'detached' });
  await blocked.click();
  await legacy.getByRole('button', { name: '用 115 官方播放器打开' }).click();
  await player.getByRole('button', { name: '关闭播放器' }).click();
  await player.waitFor({ state: 'detached' });
  assert.equal(await host.getByRole('slider').inputValue(), '8');
  assert.equal(page.url(), fileListUrl);

  await host.getByRole('button', { name: '115 官方界面' }).click();
  await page.waitForURL(/cid=2/);
  await host.getByRole('button', { name: '打开 Explorer' }).waitFor();
  await page.bringToFront();
  await page.locator('#upload').click();
  await page.locator('#upload[data-clicked="1"]').waitFor();
  await host.getByRole('button', { name: '打开 Explorer' }).click();
  await grid.waitFor();

  const workerClosed = worker.waitForEvent('close');
  await worker.evaluate(() => {
    setTimeout(() => globalThis.chrome.runtime.reload(), 50);
  });
  await workerClosed;
  const nextWorker =
    context.serviceWorkers()[0] ?? context.waitForEvent('serviceworker');
  // MV3 may start the replacement worker only when the content script sends a message.
  await page.goto('https://115.com/storage/allfiles?cid=2');
  await stubLibrary(await nextWorker);
  await page.goto('https://115.com/storage/allfiles?cid=2');
  await grid.waitFor();
  assert.equal(await host.getByRole('slider').inputValue(), '8');
  assert.equal(await host.count(), 1);
  assert.equal(await app.getAttribute('data-theme'), 'dark');
  assert.equal(await toggleTheme.getAttribute('aria-pressed'), 'true');
  await toggleTheme.click();
  assert.equal(await app.getAttribute('data-theme'), 'light');

  await page.evaluate(() => history.pushState({}, '', '/storage/other'));
  await host.waitFor({ state: 'detached' });
  await page.evaluate(() =>
    history.pushState({}, '', '/storage/allfiles?cid=2'),
  );
  await grid.waitFor();
  assert.equal(await host.count(), 1);
  console.log(
    'PASS: 115 App Mode, CDP, MV3 reload, SolidJS and UnoCSS, iframe scope, SPA disposal',
  );
  console.log(
    'PASS: single-row navigation, dark theme persistence, filtering, pagination, directory tree, fullscreen, legacy video, and embedded official fallback',
  );
} finally {
  if (cdp) await cdp.send('Browser.close').catch(() => {});
  if (b) await b.close().catch(() => {});
  if (child.exitCode === null)
    await Promise.race([once(child, 'exit'), setTimeout(3000)]);
  if (child.exitCode === null) child.kill();
  await rm(profile, {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 250,
  });
}
