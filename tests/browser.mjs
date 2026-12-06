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
  await context.route(
    /^https?:\/\/(?:115\.com|cdnimg\.115\.com|example\.test)\//,
    (route) => {
      const url = new URL(route.request().url());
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
      globalThis.fetch = async (input, opts) => {
        const url = new URL(String(input));
        if (url.origin !== 'https://webapi.115.com')
          return original(input, opts);
        if (url.pathname === '/files/cover')
          return Response.json({ state: true });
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
            ? [clip]
            : offset === '100'
              ? [clip]
              : [
                  { cid: '2', n: '样本目录' },
                  { n: '过滤项.txt', fid: '30' },
                  clip,
                ];
        return Response.json({
          state: true,
          count: cid === '0' ? 120 : 1,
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
  await host.getByRole('button', { name: '目录树', exact: true }).click();
  const tree = host.getByRole('dialog', { name: '目录树' });
  await tree.getByRole('button', { name: '📁 样本目录', exact: true }).click();
  await grid.getByRole('button', { name: '测试视频' }).waitFor();
  assert.equal(await grid.getByRole('button', { name: '样本目录' }).count(), 0);
  assert.equal(await host.getByRole('slider').inputValue(), '8');
  await page.keyboard.press('f');
  await host.getByRole('dialog', { name: '全屏缩略图' }).waitFor();
  await host.getByRole('button', { name: '退出全屏' }).click();

  const fileListUrl = page.url();
  const windowCount = context.pages().length;
  const player = host.getByRole('dialog', { name: '115 官方播放器' });
  const frame = player.frameLocator('iframe[title="115 视频播放"]');
  const playerPath = 'https://115.com/players/video/Clip123';
  await grid.getByRole('button', { name: '测试视频' }).click();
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
  await grid.getByRole('button', { name: '测试视频' }).click();
  await player.getByRole('button', { name: '关闭播放器' }).click();
  await player.waitFor({ state: 'detached' });
  assert.equal(await host.getByRole('slider').inputValue(), '8');
  assert.equal(page.url(), fileListUrl);

  await host.getByRole('button', { name: '115 官方界面' }).click();
  await page.waitForURL(/cid=2/);
  await host.getByRole('button', { name: '打开 Explorer' }).waitFor();
  await page.locator('#upload').click({ force: true });
  assert.equal(await page.locator('#upload').getAttribute('data-clicked'), '1');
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
    'PASS: filtering, columns and storage, pagination, directory tree, fullscreen, original UI, embedded official player',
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
