import { seedLegacy, unified, embeddedMounts } from './unified.mjs';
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
assert.deepEqual(manifest.permissions, ['storage', 'alarms']);
assert.deepEqual(manifest.host_permissions, [
  'https://*.115.com/*',
  'https://cdnfhnfile.115cdn.net/*',

  'https://fhnfile.oss-cn-shenzhen.aliyuncs.com/*',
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
    '--disable-backgrounding-occluded-windows',
    '--disable-features=CalculateNativeWinOcclusion',
    '--disable-renderer-backgrounding',
    '--window-size=1280,780',
    '--force-device-scale-factor=1',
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
  await page.goto('about:blank');
  let clipBuffer;
  let directCoverRequests = 0;
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#406392';
    ctx.fillRect(0, 0, 8, 8);
    return canvas.toDataURL().split(',')[1];
  });
  await context.route(
    /^https?:\/\/(?:115\.com|cdnimg\.115\.com|example\.test)\//,
    (route) => {
      const url = new URL(route.request().url());
      if (
        url.hostname === 'cdnimg.115.com' &&
        (/^\/(?:2{32}|3{32}|4{32}|5{32})$/.test(url.pathname) ||
          url.pathname.endsWith('/cover/fixture.jpg') ||
          url.pathname === '/thumb/renewed.jpg' ||
          url.pathname === '/cover/legacy.jpg') &&
        !route.request().serviceWorker()
      )
        directCoverRequests++;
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

  let fixtureGeneration = 0;
  async function stubLibrary(worker) {
    const generation = ++fixtureGeneration;
    return worker.evaluate(
      ({ fixturePng, generation }) => {
        const original = globalThis.fetch;
        globalThis.playerFixtureRequests = [];
        globalThis.coverFixtureRequests = [];
        globalThis.directoryFixtureRequests = [];
        globalThis.fetch = async (input, opts) => {
          const url = new URL(String(input));
          if (
            url.origin === 'https://cdnfhnfile.115.com' &&
            url.pathname === '/fixture.srt'
          ) {
            return new Response('1\n00:00:00,000 --> 00:00:08,000\n字幕样本\n');
          }
          if (url.origin === 'https://cdnimg.115.com') {
            globalThis.coverFixtureRequests.push({
              path: url.pathname,
              at: Date.now(),
            });
            if (url.pathname === '/' + '4'.repeat(32)) {
              return new Response(null, {
                status: 429,
                headers: { 'Retry-After': '90' },
              });
            }
            const body = Uint8Array.from(atob(fixturePng), (character) =>
              character.charCodeAt(0),
            );
            return new Response(body, {
              headers: { 'Content-Type': 'image/png' },
            });
          }
          if (url.origin !== 'https://webapi.115.com')
            return original(input, opts);
          if (url.pathname === '/files/cover')
            return Response.json({ state: true });
          if (url.pathname === '/files/download') {
            return Response.json({
              file_url:
                url.searchParams.get('pickcode') === 'Sub123'
                  ? 'https://cdnfhnfile.115.com/fixture.srt'
                  : '',
            });
          }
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
          globalThis.directoryFixtureRequests.push(
            [cid, offset, url.searchParams.get('limit')].join(':'),
          );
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
            u:
              generation === 1
                ? 'https://cdnimg.115.com/' +
                  '1'.repeat(32) +
                  '/' +
                  globalThis.directoryFixtureRequests.length
                    .toString(16)
                    .padStart(8, '0') +
                  '/cover/fixture.jpg'
                : 'https://cdnimg.115.com/thumb/renewed.jpg',
          };
          const data =
            cid === '429'
              ? [
                  {
                    ...clip,
                    fid: '24',
                    u: 'https://cdnimg.115.com/' + '4'.repeat(32),
                  },
                  {
                    ...clip,
                    fid: '25',
                    u: 'https://cdnimg.115.com/' + '5'.repeat(32),
                  },
                ]
              : cid === '2'
                ? [
                    clip,
                    { n: '测试视频.ass', fid: '31', pc: 'Ass123' },
                    { n: '测试视频.zh.srt', fid: '32', pc: 'Sub123' },
                    {
                      ...clip,
                      fid: '21',
                      n: '测试视频 2',
                      pc: 'ClipNext',
                      u:
                        generation === 1
                          ? 'https://cdnimg.115.com/' + '2'.repeat(32)
                          : '',
                    },
                    {
                      ...clip,
                      fid: '22',
                      n: '需官方播放',
                      pc: 'ClipBlocked',
                      u: 'https://cdnimg.115.com/' + '3'.repeat(32),
                    },
                  ]
                : cid === '4321'
                  ? [
                      {
                        ...clip,
                        fid: '26',
                        u: 'https://cdnimg.115.com/cover/legacy.jpg',
                      },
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
      },
      { fixturePng: png, generation },
    );
  }

  const worker =
    context.serviceWorkers()[0] ??
    (await context.waitForEvent('serviceworker'));
  await seedLegacy(worker);
  assert.equal(await stubLibrary(worker), 'Cloud115');
  assert.equal(
    await worker.evaluate(() =>
      globalThis.chrome.permissions.contains({
        origins: ['https://cdnfhnfile.115.com/*'],
      }),
    ),
    true,
    'the extension can download subtitles from the 115 file CDN',
  );
  await page.goto('https://115.com/storage/allfiles?outer=1');
  const shell = page.locator('cloud115-explorer');
  const host = shell.frameLocator('iframe[title="Cloud115 Explorer"]');
  const grid = host.locator('[data-explorer-grid]');
  await page.bringToFront();
  await grid.waitFor();
  await grid.locator('[title="115网盘"]').dispatchEvent('click');
  await grid.locator('[title="样本目录"]').waitFor({ timeout: 2500 });
  assert.equal(await grid.locator('button').count(), 2);
  assert.deepEqual(
    await host.locator('.explorer-file-scroll').evaluate((el) => {
      const { overflowY, scrollbarWidth } = getComputedStyle(el);
      return { overflowY, scrollbarWidth };
    }),
    { overflowY: 'auto', scrollbarWidth: 'none' },
  );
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
      const [, path, actions] = el.children;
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
  await toggleTheme.press('Enter');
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
  const embeddedFrame = shell.locator('iframe[title="Cloud115 Explorer"]');
  async function resize(width) {
    await embeddedFrame.evaluate((el, width) => {
      el.style.width = width;
    }, width);
    await toolbar.evaluate(
      (el, narrow) =>
        new Promise((resolve, reject) => {
          const observer = new ResizeObserver(() => {
            if (el.clientWidth <= 360 !== narrow) return;
            clearTimeout(timer);
            observer.disconnect();
            resolve();
          });
          const timer = setTimeout(() => {
            observer.disconnect();
            reject(Error('Toolbar did not resize'));
          }, 4000);
          observer.observe(el);
        }),
      width === '360px',
    );
  }
  await resize('360px');
  assert.deepEqual(await toolbarLayout(), { sameRow: true, scrollable: true });
  await resize('100%');
  await page
    .frameLocator('iframe[src="/storage/allfiles?cid=2"]')
    .frameLocator('iframe[title="Cloud115 Explorer"]')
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
  await host.getByRole('button', { name: /下一页/ }).press('Enter');
  await grid.locator('button').nth(1).waitFor({ state: 'detached' });
  await grid.locator('button').first().waitFor();
  assert.equal(await grid.locator('button').count(), 1);
  await host.getByRole('button', { name: /上一页/ }).press('Enter');
  await grid.getByRole('button', { name: '样本目录' }).waitFor();
  const rootFolder = toolbar.getByRole('button', {
    name: '打开目录树',
    exact: true,
  });
  assert.equal(
    await toolbar.getByRole('button', { name: '目录树', exact: true }).count(),
    0,
  );
  assert.equal(await rootFolder.getAttribute('aria-haspopup'), 'dialog');
  await rootFolder.press('Enter');
  const tree = host.getByRole('dialog', { name: '目录树' });
  assert.equal(await rootFolder.getAttribute('aria-expanded'), 'true');
  assert.equal(
    await tree.evaluate((el) => getComputedStyle(el).backgroundColor),
    'rgb(28, 35, 46)',
  );
  await tree.getByRole('button', { name: '展开 115网盘' }).press('Enter');
  await tree
    .getByRole('button', { name: '📁 样本目录', exact: true })
    .press('Enter');
  const videoCard = grid.locator('button[title="测试视频"]');
  await videoCard.waitFor();
  const covers = grid.locator('img[src^="data:image/png;base64,"]');
  await covers.nth(2).waitFor();
  const cold = await worker.evaluate(() => globalThis.coverFixtureRequests);
  assert.equal(
    cold.length,
    3,
    'one CDN load for each image across both frames',
  );
  assert.equal(new Set(cold.map((entry) => entry.path)).size, 3);
  assert.ok(
    cold.slice(1).every((entry, index) => entry.at - cold[index].at >= 380),
  );
  const directoryReads = () =>
    worker.evaluate(
      () =>
        globalThis.directoryFixtureRequests.filter((key) => key === '2:0:100')
          .length,
    );
  const beforeReopen = await directoryReads();
  await rootFolder.press('Enter');
  await tree
    .getByRole('button', { name: '根目录', exact: true })
    .press('Enter');
  await grid.locator('[title="115网盘"]').press('Enter');
  await grid
    .getByRole('button', { name: '样本目录', exact: false })
    .press('Enter');
  await covers.nth(2).waitFor();
  assert.equal(await directoryReads(), beforeReopen);
  assert.equal(
    await worker.evaluate(() => globalThis.coverFixtureRequests.length),
    3,
  );
  await rootFolder.press('Enter');
  await tree.getByRole('button', { name: '关闭', exact: true }).press('Enter');
  assert.equal(await rootFolder.getAttribute('aria-expanded'), 'false');
  assert.equal(await videoCard.isVisible(), true);
  assert.equal(await grid.getByRole('button', { name: '样本目录' }).count(), 0);
  assert.equal(await host.getByRole('slider').inputValue(), '8');
  await page.keyboard.press('f');
  await host.getByRole('dialog', { name: '全屏缩略图' }).waitFor();
  await host.getByRole('button', { name: '退出全屏' }).press('Enter');

  const fileListUrl = page.url();
  const windowCount = context.pages().length;
  clipBuffer = Buffer.from(
    await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 90;
      const ctx = canvas.getContext('2d');
      const capture = canvas.captureStream(12);
      const audio = new AudioContext();
      const tone = audio.createOscillator();
      const gain = audio.createGain();
      const audioTrack = audio.createMediaStreamDestination();
      gain.gain.value = 0.01;
      tone.connect(gain).connect(audioTrack);
      capture.addTrack(audioTrack.stream.getAudioTracks()[0]);
      await audio.resume();
      tone.start();
      const recorder = new MediaRecorder(capture, {
        mimeType: 'video/webm;codecs=vp8,opus',
      });
      const chunks = [];
      recorder.ondataavailable = (event) => chunks.push(event.data);
      const finished = new Promise((resolve) => {
        recorder.onstop = resolve;
      });
      recorder.start();
      for (let frame = 0; frame < 24; frame++) {
        ctx.fillStyle = frame % 2 ? '#204a75' : '#152541';
        ctx.fillRect(0, 0, 160, 90);
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      recorder.stop();
      await finished;
      capture.getTracks().forEach((track) => track.stop());
      await audio.close();
      return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
    }),
  );
  assert.ok(clipBuffer.length > 100);
  const legacy = host.getByRole('dialog', { name: 'Explorer 播放器' });
  const canvas = legacy.locator('canvas');
  await videoCard.press('Enter');
  await canvas.locator('xpath=self::*[@data-mode="2d"]').waitFor();
  const media = legacy.locator('video');
  assert.equal(await media.evaluate((el) => el.videoWidth), 160);
  const automatic = await media.evaluate(async (el) => {
    for (let attempt = 0; attempt < 25 && el.currentTime < 0.15; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    return {
      time: el.currentTime,
      playing: !el.paused || el.ended,
      muted: el.muted,
      audioBytes: el.webkitAudioDecodedByteCount,
    };
  });
  assert.ok(
    automatic.playing && automatic.time >= 0.15,
    'one click starts playback without a second user gesture',
  );
  assert.equal(automatic.muted, false, 'playback starts unmuted');
  assert.ok(automatic.audioBytes > 0, 'playback decodes the audio track');
  const caption = legacy.locator('.legacy-player-caption');
  await caption.filter({ hasText: '字幕样本' }).waitFor();
  async function assertRenderedVideo() {
    // Decoding can succeed while the Babylon canvas stays black. Inspect its rendered pixels.
    let pixel = [0, 0, 0];
    for (let attempt = 0; attempt < 8; attempt++) {
      pixel = await canvas.evaluate(async (frame) => {
        const probe = document.createElement('canvas');
        probe.width = probe.height = 1;
        const ctx = probe.getContext('2d');
        return new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => reject(Error('No animation frame')),
            3000,
          );
          requestAnimationFrame(() => {
            clearTimeout(timer);
            ctx.drawImage(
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
            resolve([...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3));
          });
        });
      });
      if (pixel[2] > 35 && pixel[2] > pixel[0]) return;
      await setTimeout(100);
    }
    assert.fail(
      'Expected the blue video frame on the canvas, got RGB ' + pixel.join(','),
    );
  }
  await assertRenderedVideo();
  assert.equal(await media.evaluate((el) => el.loop), false);
  await canvas.press('m');
  assert.equal(await media.evaluate((el) => el.muted), true);
  await canvas.press('m');
  assert.equal(await media.evaluate((el) => el.muted), false);
  await canvas.press('v');
  assert.equal(await canvas.getAttribute('data-mode'), 'sbs');
  await assertRenderedVideo();
  await canvas.press('ArrowDown');
  await worker.evaluate(async () => {
    for (let i = 0; i < 40; i++) {
      if (globalThis.playerFixtureRequests.includes('ClipNext')) return;
      await new Promise((resolve) => setTimeout(resolve, 75));
    }
    throw Error(JSON.stringify(globalThis.playerFixtureRequests));
  });
  await caption.waitFor({ state: 'detached' });
  await canvas.press('q');
  await legacy.waitFor({ state: 'detached' });
  await videoCard.waitFor();
  await videoCard.press('Enter');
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

  const player = shell.getByRole('dialog', { name: '115 官方播放器' });
  const frame = player.frameLocator('iframe[title="115 视频播放"]');
  const playerPath = 'https://115.com/players/video/ClipBlocked';
  const blocked = grid.locator('button[title="需官方播放"]');
  await blocked.press('Enter');
  await legacy
    .getByRole('button', { name: '用 115 官方播放器打开' })
    .press('Enter');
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
  await blocked.press('Enter');
  await legacy
    .getByRole('button', { name: '用 115 官方播放器打开' })
    .press('Enter');
  await player.getByRole('button', { name: '关闭播放器' }).press('Enter');
  await player.waitFor({ state: 'detached' });
  assert.equal(await host.getByRole('slider').inputValue(), '8');
  assert.equal(page.url(), fileListUrl);

  await host.getByRole('button', { name: '115 官方界面' }).press('Enter');
  await page.waitForURL(/cid=2/);
  await shell.getByRole('button', { name: '打开 Explorer' }).waitFor();
  await page.bringToFront();
  assert.equal(
    await page.locator('#upload').evaluate((button) => {
      const box = button.getBoundingClientRect();
      if (
        document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        ) !== button
      )
        return false;
      button.click();
      return button.dataset.clicked === '1';
    }),
    true,
  );
  await page.locator('#upload[data-clicked="1"]').waitFor();
  await shell
    .getByRole('button', { name: '打开 Explorer' })
    .dispatchEvent('click');
  await page.waitForURL(/cid=2$/);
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
  const restarted = await nextWorker;
  await stubLibrary(restarted);
  await page.goto('https://115.com/storage/allfiles?cid=2');
  await grid.waitFor();
  await covers.nth(2).waitFor();
  assert.equal(
    await restarted.evaluate(() => globalThis.coverFixtureRequests.length),
    0,
  );
  assert.equal(
    directCoverRequests,
    0,
    'covers are never requested separately by the file cards',
  );
  const counts = await toolbar
    .locator('.explorer-request-count')
    .getAttribute('title');
  assert.match(counts, /115 接口请求 1 · 封面下载请求 0 · 本地封面命中 3/);
  assert.equal(await host.getByRole('slider').inputValue(), '8');
  assert.equal(await shell.count(), 1);
  assert.equal(await app.getAttribute('data-theme'), 'dark');
  assert.equal(await toggleTheme.getAttribute('aria-pressed'), 'true');
  await toggleTheme.press('Enter');
  assert.equal(await app.getAttribute('data-theme'), 'light');

  await page.evaluate(() => history.pushState({}, '', '/storage/other'));
  await shell.waitFor({ state: 'detached' });
  await page.evaluate(() =>
    history.pushState({}, '', '/storage/allfiles?cid=2'),
  );
  await grid.waitFor();
  assert.equal(await shell.count(), 1);

  await page.goto('https://115.com/unmatched');
  await page.evaluate(async (base64) => {
    const image = new Blob(
      [Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))],
      {
        type: 'image/png',
      },
    );
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('explorer_cover_db', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('covers');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const tx = db.transaction('covers', 'readwrite');
        tx.objectStore('covers').put(image, '26');
        tx.oncomplete = () => {
          db.close();
          resolve();
        };
        tx.onabort = () => reject(tx.error);
      };
    });
  }, png);
  await page.goto('https://115.com/storage/allfiles?cid=4321');
  await covers.first().waitFor();
  assert.match(
    await toolbar.locator('.explorer-request-count').getAttribute('title'),
    /115 接口请求 1 · 封面下载请求 0 · 本地封面命中 1/,
  );
  assert.equal(
    await restarted.evaluate(() => globalThis.coverFixtureRequests.length),
    0,
    'the UserScript cover database is reusable from the same profile',
  );
  assert.equal(directCoverRequests, 0);

  await page.goto('https://115.com/storage/allfiles?cid=429');
  await toolbar
    .locator('.explorer-request-count[title*="封面下载请求 1"]')
    .waitFor();
  await setTimeout(550);
  assert.deepEqual(
    await restarted.evaluate(() =>
      globalThis.coverFixtureRequests.map((entry) => entry.path),
    ),
    ['/' + '4'.repeat(32)],
    'a rate-limited CDN response stops the remaining downloads',
  );
  await unified(page, restarted, clipBuffer);
  await embeddedMounts(page, host, grid);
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
