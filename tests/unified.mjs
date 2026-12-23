import assert from 'node:assert/strict';

export async function seedLegacy(worker) {
  await worker.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('explorer-cover-cache', 1);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore('covers', {
            keyPath: 'fid',
          });
          store.createIndex('inserted', 'inserted');
          store.put({
            fid: '99',
            image: new Blob(['old'], { type: 'image/png' }),
            inserted: 1,
          });
        };
        req.onsuccess = () => {
          req.result.close();
          resolve();
        };
        req.onerror = () => reject(req.error);
      }),
  );
}
export async function unified(page, worker, clip) {
  page.on('pageerror', (err) => console.error(err.message));
  await page.goto(new URL('local.html', worker.url()).href);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.bringToFront();
  const card = (name) => page.locator('.explorer-card[title="' + name + '"]');
  const root = () =>
    page.locator('.explorer-breadcrumb button').first().dispatchEvent('click');
  await card('115网盘').dispatchEvent('click');
  await card('样本目录').dispatchEvent('click');
  await card('测试视频').dispatchEvent('click');
  await page.locator('canvas[data-mode="2d"]').waitFor();
  await page.keyboard.press('q');
  await root();
  await page.evaluate(
    async (bytes) => {
      const fs = await navigator.storage.getDirectory();
      const a = await fs.getDirectoryHandle('Movies', { create: true });
      const b = await fs.getDirectoryHandle('NAS', { create: true });
      const dir = await a.getDirectoryHandle('Sub', { create: true });
      for (const name of ['10.webm', '2.webm']) {
        const handle = await dir.getFileHandle(name, { create: true });
        const stream = await handle.createWritable();
        await stream.write(new Uint8Array(bytes));
        await stream.close();
      }
      for (const suffix of ['.srt', '.chinese.srt']) {
        const file = await dir.getFileHandle('2.ja.whisperjav' + suffix, {
          create: true,
        });
        const writer = await file.createWritable();
        await writer.write('1\n00:00:00,000 --> 00:00:30,000\n' + suffix);
        await writer.close();
      }
      const dirs = [a, b];
      window.showDirectoryPicker = async (opts) =>
        opts.mode === 'read' && dirs.shift();
    },
    [...clip],
  );
  for (const name of ['Movies', 'NAS']) {
    await page.getByText('＋ 添加本地目录').dispatchEvent('click');
    await card(name).waitFor();
  }
  await page.reload();
  await card('NAS').waitFor();
  await page.evaluate(() => {
    FileSystemDirectoryHandle.prototype.queryPermission = async () => 'prompt';
    FileSystemDirectoryHandle.prototype.requestPermission = async (opts) => {
      if (opts.mode !== 'read') throw Error('excess permission');
      FileSystemDirectoryHandle.prototype.queryPermission = async () =>
        'granted';
      return 'granted';
    };
  });
  await card('Movies').dispatchEvent('click');
  await page.getByText('重新授权', { exact: true }).dispatchEvent('click');
  await card('Sub').dispatchEvent('click');
  const images = page.locator('.explorer-card img');
  await images.nth(1).waitFor();
  assert.equal(await images.first().getAttribute('alt'), '2.webm');
  const records = () =>
    page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const req = indexedDB.open('explorer-cover-cache');
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction(['covers', 'access']);
            const all = tx.objectStore('covers').getAll();
            const total = tx.objectStore('access').getAll();
            tx.oncomplete = () => {
              const entries = all.result;
              db.close();
              resolve({
                old: entries.some((x) => x.fid === '99' && x.image.size === 3),
                cloud: entries.some((x) => x.fid === '20'),
                bytes: total.result.reduce((sum, row) => sum + row.bytes, 0),
                sum: entries.reduce((n, e) => n + e.image.size, 0),
                local: entries
                  .filter((x) => x.fid.startsWith('local:'))
                  .map((x) => [
                    x.fid,
                    x.size,
                    x.lastModified,
                    x.inserted,
                    x.image.type,
                  ]),
              });
            };
          };
          req.onerror = () => reject(req.error);
        }),
    );
  const first = await records();
  assert.ok(first.old && first.cloud);
  assert.equal(first.sum, first.bytes);
  assert.equal(first.local.length, 2);
  assert.equal(first.local[0][4], 'image/webp');
  await card('2.webm').dispatchEvent('click');
  await page.waitForFunction(
    () => document.querySelector('.viewer video')?.videoWidth === 160,
  );
  const src = await page.locator('.viewer video').getAttribute('src');
  await page.keyboard.press('v');
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction((old) => {
    const v = document.querySelector('.viewer video');
    return v?.videoWidth === 160 && v.src !== old;
  }, src);
  await page.keyboard.press('Escape');
  await page.reload();
  await card('Movies').dispatchEvent('click');
  await card('Sub').dispatchEvent('click');
  await images.nth(1).waitFor();
  assert.deepEqual(await records(), first);
  await page.locator('.explorer-request-count[title*="命中 2"]').waitFor();
  await page.evaluate(async () => {
    let dir = await navigator.storage.getDirectory();
    for (const n of ['Movies', 'Sub']) dir = await dir.getDirectoryHandle(n);
    const handle = await dir.getFileHandle('2.webm');
    const stream = await handle.createWritable();
    await stream.write(await handle.getFile());
    await stream.close();
  });
  await page.getByText('刷新', { exact: true }).dispatchEvent('click');
  await images.nth(1).waitFor();
  const next = await records();
  assert.equal(next.sum, next.bytes);
  assert.notEqual(next.local[1][3], first.local[1][3]);
  assert.deepEqual(next.local[0], first.local[0]);
  await root();
  await page.locator('summary').first().dispatchEvent('click');
  page.once('dialog', (d) => d.accept('Network'));
  await page
    .locator('.mount-menu>div')
    .filter({ hasText: 'NAS' })
    .getByText('修改显示名称')
    .dispatchEvent('click');
  await card('Network').waitFor();
  page.once('dialog', (d) => d.accept());
  await page
    .locator('.mount-menu>div')
    .filter({ hasText: 'Network' })
    .getByText('移除挂载')
    .dispatchEvent('click');
  await card('Network').waitFor({ state: 'detached' });
  await page.reload();
  await card('Movies').waitFor();
  assert.equal(await card('Network').count(), 0);
  assert.equal(
    await page.evaluate(
      async () =>
        (
          await (
            await navigator.storage.getDirectory()
          ).getDirectoryHandle('NAS')
        ).name,
    ),
    'NAS',
  );
  console.log(
    'PASS: unified extension page, cloud playback, mounts, permissions, local playback and shared cache',
  );
}

export async function embeddedMounts(page, host, grid) {
  const url = 'https://115.com/storage/allfiles';
  await page.goto(url);
  const card = (name) => grid.locator('[title="' + name + '"]');
  await card('Movies').waitFor();
  assert.equal(
    await page.evaluate(async () =>
      (await indexedDB.databases()).some((d) =>
        ['explorer-mounts', 'explorer-cover-cache'].includes(d.name),
      ),
    ),
    false,
  );
  async function choose(button, label) {
    const opened = page.context().waitForEvent('page');
    await button.press('Enter');
    const popup = await opened;
    const action = popup.getByRole('button', { name: label });
    await action.waitFor();
    await popup.evaluate(() => {
      window.showDirectoryPicker = async ({ mode }) =>
        mode === 'read' &&
        (await navigator.storage.getDirectory()).getDirectoryHandle('NAS');
      FileSystemDirectoryHandle.prototype.requestPermission = async ({
        mode,
      }) => (mode === 'read' ? 'granted' : 'denied');
    });
    const closed = popup.waitForEvent('close');
    await action.dispatchEvent('click').catch((error) => {
      if (!popup.isClosed()) throw error;
    });
    await closed;
    await page.bringToFront();
  }
  await choose(host.getByText('＋ 添加本地目录'), '选择本地目录');
  await card('NAS').waitFor();
  await page.reload();
  await card('NAS').waitFor();
  await host.locator('summary').first().press('Enter');
  const row = host.locator('.mount-menu>div').filter({ hasText: 'NAS' });
  await row.getByText('修改显示名称').press('Enter');
  await host.locator('dialog input').fill('Network');
  await host.locator('dialog').getByText('确定').press('Enter');
  await card('Network').waitFor();
  await host
    .locator('.mount-menu>div')
    .filter({ hasText: 'Network' })
    .getByText('移除挂载')
    .press('Enter');
  await host.locator('dialog').getByText('确定').press('Enter');
  await card('Network').waitFor({ state: 'detached' });
  await host.locator('summary').first().press('Enter');
  await grid.evaluate(() => {
    const proto = FileSystemDirectoryHandle.prototype,
      query = proto.queryPermission;
    proto.queryPermission = async () => {
      proto.queryPermission = query;
      return 'prompt';
    };
  });
  await card('Movies').press('Enter');
  await choose(host.getByText('重新授权', { exact: true }), /重新授权/);
  await card('Sub').press('Enter');
  await grid.locator('img').nth(1).waitFor();
  await host.locator('.explorer-request-count[title*="命中 2"]').waitFor();
  await card('2.webm').press('Enter');
  const viewer = host.locator('.viewer video');
  await viewer.waitFor({ state: 'attached' });
  await host
    .locator('.viewer .legacy-player-caption')
    .filter({ hasText: '.chinese.srt' })
    .waitFor();
  const src = await viewer.getAttribute('src');
  assert.match(src, /^blob:chrome-extension:/);
  await page.evaluate(() => document.body.replaceChildren());
  assert.equal(await viewer.getAttribute('src'), src);
  assert.equal(page.url(), url);
  await page.keyboard.press('ArrowDown');
  await host
    .locator('.viewer video:not([src="' + src + '"])')
    .waitFor({ state: 'attached' });
  await host
    .locator('.viewer .legacy-player-caption')
    .waitFor({ state: 'detached' });
  await page.keyboard.press('Escape');
  await viewer.waitFor({ state: 'detached' });
  assert.equal(
    await grid.evaluate(
      async (_, url) =>
        fetch(url).then(
          () => true,
          () => false,
        ),
      src,
    ),
    false,
  );
  console.log(
    'PASS: embedded picker, mount restore, rename/remove, reauthorization, shared local hits, DOM replacement and playback cleanup',
  );
}
