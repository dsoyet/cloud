import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';

const { values } = parseArgs({
  options: {
    port: { type: 'string', default: '9335' },
    'observe-ms': { type: 'string', default: '0' },
    screenshot: { type: 'boolean', default: false },
  },
});
const port = Number(values.port);
const observe = Number(values['observe-ms']);
if (
  !Number.isInteger(port) ||
  port < 1024 ||
  port > 65535 ||
  !Number.isInteger(observe) ||
  observe < 0 ||
  observe > 30000
) {
  throw new Error(
    'Use a local port (1024–65535) and an observation window of 0–30000 ms.',
  );
}
const endpoint = 'http://127.0.0.1:' + port;
const browser = await chromium.connectOverCDP(endpoint, { timeout: 7000 });
try {
  const version = await fetch(endpoint + '/json/version').then((response) =>
    response.json(),
  );
  const result = {
    browser: version.Browser,
    workers: [],
    frames: [],
    console: {},
  };
  let activePage;
  for (const context of browser.contexts()) {
    for (const worker of context.serviceWorkers()) {
      const manifest = await worker
        .evaluate(() => globalThis.chrome?.runtime?.getManifest?.())
        .catch(() => null);
      if (manifest?.name === 'Cloud115')
        result.workers.push({
          name: manifest.name,
          version: manifest.version,
          manifestVersion: manifest.manifest_version,
        });
    }
    for (const page of context.pages()) {
      if (new URL(page.url()).origin !== 'https://115.com') continue;
      page.on('console', (message) => {
        const level = message.type();
        result.console[level] = (result.console[level] ?? 0) + 1;
      });
      page.on('pageerror', () => {
        result.console.pageError = (result.console.pageError ?? 0) + 1;
      });
      for (const frame of page.frames()) {
        const url = new URL(frame.url());
        if (url.origin !== 'https://115.com') continue;
        const summary = await frame
          .evaluate(() => {
            const root =
              document.querySelector('cloud115-explorer')?.shadowRoot;
            const app = root?.querySelector('#explorer-root');
            const grid = root?.querySelector('[data-explorer-grid]');
            return {
              top: window.top === window,
              mounted: Boolean(app),
              cards: grid?.children.length ?? 0,
              columns:
                root?.querySelector('input[type="range"]')?.value ?? null,
              unoFlex: Boolean(app && getComputedStyle(app).display === 'flex'),
              error: Boolean(root?.querySelector('[role="alert"]')),
            };
          })
          .catch(() => null);
        if (!summary) continue;
        result.frames.push({
          area: url.pathname.startsWith('/storage/') ? 'storage' : 'other',
          ...summary,
        });
        if (summary.mounted) activePage ??= page;
      }
    }
  }
  if (observe) await setTimeout(observe);
  if (values.screenshot) {
    if (!activePage)
      throw new Error('Open a 115 storage page with the Explorer view first.');
    const local = process.env.LOCALAPPDATA;
    if (!local) throw new Error('Windows LocalAppData is unavailable.');
    const dir = join(local, 'Cloud115', 'Cache', 'Diagnostics');
    await mkdir(dir, { recursive: true });
    const path = join(dir, 'cloud115-' + Date.now() + '.png');
    await activePage.screenshot({ path });
    result.screenshot = path;
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  // Disconnect from CDP without closing the externally launched account session.
  await browser.close();
}
