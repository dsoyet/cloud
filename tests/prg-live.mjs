import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium } from 'playwright';
import { startMcpProbe } from './prg-mcp-probe.mjs';

if (process.env.PRG_LIVE_TEST !== '1') {
  throw new Error(
    'Set PRG_LIVE_TEST=1 for the dedicated Development profile only. This test restarts that browser.',
  );
}
const port = Number(process.env.CLOUD115_CDP_PORT ?? '9335');
const cdpEndpoint = 'http://127.0.0.1:' + port;
const devBuild = resolve(process.env.PRG_EXTENSION_DIR ?? '.output/chrome-mv3');
const browserPath = process.env.CLOUD115_BROWSER;
const profile = process.env.CLOUD115_DEV_PROFILE;
assert.ok(
  browserPath && profile && Number.isInteger(port) && port > 0 && port < 65536,
);
const binaries = resolve(
  process.env.PRG_TEST_BIN ?? 'resource-gateway/target/release',
);
const suffix = process.platform === 'win32' ? '.exe' : '';
const server = join(binaries, 'prg-server' + suffix);
const cli = join(binaries, 'prg-cli' + suffix);
const run = promisify(execFile);
const reader = randomBytes(32).toString('hex');
const provider = randomBytes(32).toString('hex');
const mcpSecret =
  process.env.PRG_MCP_LIVE_TEST === '1'
    ? randomBytes(32).toString('hex')
    : undefined;
const temporary = await mkdtemp(join(tmpdir(), 'cloud115-prg-test-'));
let gateway;
let browser;
let options;
let mcp;
let testConfigured = false;
const settings = {};
let previousSettings;
let extensionOrigin;
const providerId = 'cloud115.cs64';
const procedure = 'prg.provider.' + providerId + '.';

async function unusedPort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((res, rej) =>
    listener.close((error) => (error ? rej(error) : res())),
  );
  return port;
}

async function until(check, label, attempts = 50) {
  for (let index = 0; index < attempts; index++) {
    try {
      const result = await check();
      if (result) return result;
    } catch {
      // Only record the test label. RPCs may contain private metadata.
    }
    await setTimeout(300);
  }
  throw new Error(label);
}

async function command(args, secret = reader, authId = 'local_reader') {
  const config = {
    ...process.env,
    PRG_ENDPOINT: settings.endpoint,
    PRG_AUTH_ID: authId,
    PRG_SECRET: secret,
  };
  try {
    const { stdout } = await run(cli, ['--timeout-ms', '2000', ...args], {
      env: config,
      windowsHide: true,
    });
    return JSON.parse(stdout);
  } catch (error) {
    try {
      return JSON.parse(error.stderr);
    } catch {
      throw new Error('PRG CLI failed without a structured result.');
    }
  }
}

function startGateway() {
  gateway = spawn(server, ['--config', join(temporary, 'gateway.toml')], {
    env: {
      ...process.env,
      PRG_CLOUD115_SECRET: provider,
      PRG_READER_SECRET: reader,
      ...(mcpSecret ? { PRG_MCP_SECRET: mcpSecret } : {}),
    },
    stdio: 'ignore',
    windowsHide: true,
  });
  return until(
    async () => (await command(['ping'])).ok,
    'Gateway ping timed out',
  );
}

async function stopGateway() {
  if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
    const exited = once(gateway, 'exit');
    gateway.kill();
    await exited;
  }
}

async function attach() {
  browser = await chromium.connectOverCDP(cdpEndpoint, { timeout: 2000 });
  const context = browser.contexts()[0];
  const app = await until(
    () =>
      context.pages().find((page) => {
        try {
          const url = new URL(page.url());
          return (
            url.origin === 'https://115.com' &&
            /^\/storage\/allfiles\/?$/.test(url.pathname)
          );
        } catch {
          return false;
        }
      }),
    '115 App Mode page not found',
  );
  return { context, app };
}

async function worker(context) {
  return until(async () => {
    for (const peer of context.serviceWorkers()) {
      const manifest = await peer.evaluate(() =>
        globalThis.chrome?.runtime?.getManifest(),
      );
      if (manifest?.name === 'Cloud115' && manifest.options_ui) return peer;
    }
  }, 'PRG build is not loaded');
}

async function configure(page, values, enabled) {
  await page.locator('#settings button').waitFor();
  await page.waitForFunction(
    () => !document.querySelector('#settings button').disabled,
  );
  await page.evaluate(
    ({ fields, active }) => {
      document.getElementById('enabled').checked = active;
      for (const [key, value] of Object.entries(fields))
        document.getElementById(key).value = value;
      document.getElementById('settings').requestSubmit();
    },
    { fields: values, active: enabled },
  );
  await page.waitForFunction(
    () => document.getElementById('feedback').textContent === '已保存',
  );
}

const onLine = async () =>
  (await command(['provider', 'list'])).providers?.find(
    (item) => item.provider_id === providerId,
  );
const ping = () => command(['call', procedure + 'ping']);
const pageHeaders = (page) =>
  page.evaluate(() => {
    const root = document.querySelector('cloud115-explorer')?.shadowRoot;
    return {
      app: !!root?.querySelector('#explorer-root'),
      cards: root?.querySelector('[data-explorer-grid]')?.children.length ?? 0,
      dialog: !!root?.querySelector('dialog'),
    };
  });

try {
  let { context, app } = await attach();
  assert.equal(
    (await pageHeaders(app)).dialog,
    false,
    'close the current player before the live test',
  );
  await app
    .getByRole('button', { name: 'PRG 设置' })
    .waitFor({ timeout: 6000 });
  [options] = await Promise.all([
    context.waitForEvent('page', { timeout: 8000 }),
    app.getByRole('button', { name: 'PRG 设置' }).click(),
  ]);
  let currentWorker = await worker(context);
  const origin = 'chrome-extension://' + new URL(currentWorker.url()).hostname;
  extensionOrigin = origin;
  await options.waitForURL(origin + '/options.html');
  const settingsOrigin = await options.locator('#origin').textContent();
  assert.equal(settingsOrigin, origin);
  await options.waitForFunction(
    () => !document.querySelector('#settings button').disabled,
  );
  const previous = await options.locator('#enabled').isChecked();
  const occupied = await options.evaluate(
    () => !!document.getElementById('secret').value,
  );
  assert.equal(
    previous || occupied,
    false,
    'use a development profile without an existing PRG identity',
  );
  previousSettings = await options.evaluate(() =>
    Object.fromEntries(
      ['endpoint', 'realm', 'providerId', 'hostId', 'authId'].map((field) => [
        field,
        document.getElementById(field).value,
      ]),
    ),
  );

  const gatewayPort = await unusedPort();
  let configFile = await readFile(
    'resource-gateway/config.example.toml',
    'utf8',
  );
  if (mcpSecret) {
    configFile +=
      '\n' +
      (await readFile(
        'resource-gateway/config.mcp-consumer.example.toml',
        'utf8',
      ));
  }
  await writeFile(
    join(temporary, 'gateway.toml'),
    configFile
      .replace('chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', origin)
      .replace('127.0.0.1:18765', '127.0.0.1:' + gatewayPort),
  );
  Object.assign(settings, {
    endpoint: 'ws://127.0.0.1:' + gatewayPort + '/ws',
    realm: 'prg',
    providerId,
    hostId: 'cs64',
    authId: 'cloud115_cs64',
    secret: provider,
  });
  await startGateway();
  testConfigured = true;
  await configure(options, settings, true);
  const first = await until(onLine, 'initial registration timed out');
  assert.equal((await ping()).ok, true);
  const state = await command(['call', procedure + 'status']);
  assert.equal(
    state.login_state,
    'authenticated',
    'Development profile must be signed in to 115',
  );
  const countBrowserReads = (peer) =>
    peer.evaluate(
      () =>
        performance.getEntriesByType('resource').filter((entry) => {
          const url = new URL(entry.name);
          return (
            url.origin === 'https://webapi.115.com' && url.pathname === '/files'
          );
        }).length,
    );
  const oldReads = await countBrowserReads(currentWorker);
  const list = await command([
    'call',
    procedure + 'resource.list',
    '--kwargs',
    '{"limit":2}',
  ]);
  assert.ok(
    Array.isArray(list.resources) &&
      list.resources.length > 0 &&
      list.resources.length <= 2,
  );
  assert.ok(
    list.resources.every(
      (entry) =>
        Object.keys(entry).sort().join(',') ===
        'modified_at,name,resource_id,size,type',
    ),
  );
  const delta = (await countBrowserReads(currentWorker)) - oldReads;
  assert.ok(delta >= 1, 'the 115 browser must perform the directory fetch');
  const invalid = await command([
    'call',
    procedure + 'resource.list',
    '--kwargs',
    '{"limit":101}',
  ]);
  assert.equal(invalid.error, 'wamp.error.invalid_argument');
  assert.equal(await countBrowserReads(currentWorker), oldReads + delta);
  assert.equal(
    (await command(['call', 'prg.provider.register'])).error,
    'wamp.error.not_authorized',
  );
  assert.equal(
    (await command(['ping'], randomBytes(32).toString('hex'))).error,
    'wamp.error.authentication_failed',
  );
  console.log(
    JSON.stringify({
      authenticated: true,
      ping: true,
      login: state.login_state,
      resourceCount: list.resources.length,
      browserDirectoryReads: delta,
      unauthorizedDenied: true,
    }),
  );

  if (mcpSecret) {
    mcp = await startMcpProbe(join(binaries, 'prg-mcp' + suffix), {
      PRG_ENDPOINT: settings.endpoint,
      PRG_REALM: settings.realm,
      PRG_MCP_AUTH_ID: 'mcp.chatgpt',
      PRG_MCP_SECRET: mcpSecret,
    });
    assert.equal((await mcp.call('get_gateway_status')).connected, true);
    assert.ok(
      (await mcp.call('list_providers')).providers.some(
        (item) => item.provider_id === providerId,
      ),
    );
    const mcpStatus = await mcp.call('get_provider_status', {
      provider_id: providerId,
    });
    assert.equal(mcpStatus.login_state, 'authenticated');
    const prior = await countBrowserReads(currentWorker);
    const rootArgs = { provider_id: providerId, limit: 1 };
    const root = await mcp.call('list_directory', rootArgs);
    assert.ok(
      root.items?.length > 0 && root.has_more && root.next_cursor,
      'Root pagination: ' +
        JSON.stringify({
          count: root.items?.length,
          hasMore: root.has_more,
          error: root.error,
        }),
    );
    const next = await mcp.call('list_directory', {
      ...rootArgs,
      cursor: root.next_cursor,
    });
    assert.ok(next.items?.length > 0);
    assert.ok(
      next.items.every(
        (item) =>
          !root.items.some(
            (previous) => previous.resource_id === item.resource_id,
          ),
      ),
    );
    let directory = [...root.items, ...next.items].find(
      (item) => item.type === 'folder',
    );
    if (!directory) {
      const candidates = await mcp.call('list_directory', {
        provider_id: providerId,
        limit: 20,
      });
      directory = candidates.items?.find((item) => item.type === 'folder');
    }
    assert.ok(directory, 'No directory was returned in the root metadata');
    const selected = await mcp.call('list_directory', {
      provider_id: providerId,
      directory_id: directory.resource_id,
      limit: 2,
    });
    assert.equal(selected.directory_id === directory.resource_id, true);
    assert.ok(Array.isArray(selected.items));
    for (const item of [...root.items, ...next.items, ...selected.items]) {
      assert.equal(
        Object.keys(item).sort().join(','),
        'modified_at,name,resource_id,size,type',
      );
    }
    const denied = await command(
      ['call', procedure + 'offline.add'],
      mcpSecret,
      'mcp.chatgpt',
    );
    assert.equal(denied.error, 'wamp.error.not_authorized');
    const browserReads = (await countBrowserReads(currentWorker)) - prior;
    assert.ok(
      browserReads >= 3,
      'the Browser Worker must fetch both root pages and the subdirectory',
    );
    console.log(
      JSON.stringify({
        mcp: true,
        tools: 4,
        rootItems: root.items.length,
        nextItems: next.items.length,
        childItems: selected.items.length,
        browserReads,
        writeDenied: true,
      }),
    );
  }
  await options.close();
  options = undefined;
  await browser.close();
  await setTimeout(32_000);
  assert.equal(
    (await ping()).ok,
    true,
    'MV3 Provider must remain available while idle',
  );
  ({ context, app } = await attach());
  assert.ok((await pageHeaders(app)).app, 'Explorer UI must remain mounted');
  await stopGateway();
  if (mcp)
    assert.equal((await mcp.call('get_gateway_status')).connected, false);
  await startGateway();
  const rejoined = await until(
    onLine,
    'reconnection after Gateway restart timed out',
  );
  assert.notEqual(first.instance_id, rejoined.instance_id);
  assert.equal((await ping()).ok, true);
  if (mcp) {
    await until(
      async () => (await mcp.call('get_gateway_status')).connected,
      'MCP reconnect after Gateway restart timed out',
    );
  }

  const browserControl = await browser.newBrowserCDPSession();
  await browserControl.send('Browser.close').catch(() => {});
  await until(
    async () =>
      (await command(['provider', 'status', providerId])).online === false,
    'offline status timed out',
  );
  if (mcp) {
    assert.equal(
      (await mcp.call('get_provider_status', { provider_id: providerId }))
        .online,
      false,
    );
    assert.equal(
      (await mcp.call('list_directory', { provider_id: providerId })).error,
      'provider_offline',
    );
  }
  await until(async () => {
    try {
      await fetch(cdpEndpoint + '/json/version', {
        signal: AbortSignal.timeout(500),
      });
      return false;
    } catch {
      return true;
    }
  }, 'previous browser did not exit');
  const restarted = spawn(
    browserPath,
    [
      '--user-data-dir=' + profile,
      '--load-extension=' + devBuild,
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=' + port,
      '--no-first-run',
      '--no-default-browser-check',
      '--app=https://115.com/storage/allfiles',
    ],
    { detached: true, stdio: 'ignore' },
  );
  await once(restarted, 'spawn');
  restarted.unref();
  await until(
    async () =>
      (
        await fetch(cdpEndpoint + '/json/version', {
          signal: AbortSignal.timeout(500),
        })
      ).ok,
    'development browser restart timed out',
  );
  ({ context, app } = await attach());
  const restored = await until(
    onLine,
    'Provider did not recover after browser restart',
  );
  assert.notEqual(rejoined.instance_id, restored.instance_id);
  assert.equal((await ping()).ok, true);
  if (mcp) {
    assert.equal(
      (await mcp.call('get_provider_status', { provider_id: providerId }))
        .online,
      true,
    );
    console.log(
      JSON.stringify({
        mcpGatewayRecovered: true,
        mcpProviderOffline: true,
        mcpProviderRecovered: true,
      }),
    );
  }
  currentWorker = await worker(context);
  await app
    .getByRole('button', { name: 'PRG 设置' })
    .waitFor({ timeout: 10000 });
  options = await context.newPage();
  await options.goto(
    'chrome-extension://' +
      new URL(currentWorker.url()).hostname +
      '/options.html',
  );
  console.log(
    JSON.stringify({
      idle: true,
      gatewayRestart: true,
      offline: true,
      browserRestart: true,
      explorer: (await pageHeaders(app)).app,
    }),
  );
} finally {
  try {
    if (testConfigured && !browser?.isConnected()) {
      browser = await chromium.connectOverCDP(cdpEndpoint, { timeout: 2000 });
    }
    if (testConfigured && browser?.isConnected()) {
      if (!options || options.isClosed()) {
        options = await browser.contexts()[0].newPage();
        await options.goto(extensionOrigin + '/options.html');
      }
      await configure(options, { ...previousSettings, secret: '' }, false);
    }
  } finally {
    await options?.close().catch(() => {});
    await browser?.close().catch(() => {});
    await mcp?.close();
    await stopGateway();
    await rm(temporary, { recursive: true, force: true });
  }
}
