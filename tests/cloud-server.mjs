import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const binary =
  process.env.CLOUD_TEST_BINARY ||
  resolve(
    'resource-gateway/target/release/cloud-server' +
      (process.platform === 'win32' ? '.exe' : ''),
  );
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const publicJwk = {
  ...publicKey.export({ format: 'jwk' }),
  alg: 'RS256',
  kid: 'fixture',
  use: 'sig',
};
const now = Math.floor(Date.now() / 1000);
const issuer = 'https://dsoleaf.top/auth';
const resource = 'https://sha.dsoleaf.top/mcp/cloud';
function token(overrides = {}) {
  const part = (value) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const encoded =
    part({ alg: 'RS256', typ: 'at+jwt', kid: 'fixture' }) +
    '.' +
    part({
      iss: issuer,
      aud: resource,
      sub: 'owner-fixture',
      iat: now,
      exp: now + 120,
      client_id: 'cloud-chatgpt',
      preferred_username: 'share',
      scope: 'openid cloud115:manage',
      ...overrides,
    });
  return (
    encoded +
    '.' +
    sign('sha256', Buffer.from(encoded), privateKey).toString('base64url')
  );
}

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
async function unusedPort() {
  const server = createServer();
  const port = await listen(server);
  await new Promise((done) => server.close(done));
  return port;
}
const jwks = createServer((_request, response) => {
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify({ keys: [publicJwk] }));
});
const keysPort = await listen(jwks);
const http = await unusedPort();
const ws = await unusedPort();
const base = 'http://127.0.0.1:' + http;
const child = spawn(binary, [], {
  env: {
    ...process.env,
    CLOUD_HTTP_BIND: '127.0.0.1:' + http,
    CLOUD_PRG_BIND: '127.0.0.1:' + ws,
    CLOUD_JWKS_URL: 'http://127.0.0.1:' + keysPort + '/jwks',
  },
  stdio: ['ignore', 'ignore', 'inherit'],
  windowsHide: true,
});
let requestId = 0;
const mcp = (method, params, access = token()) =>
  fetch(base + '/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-11-25',
      ...(access ? { authorization: 'Bearer ' + access } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++requestId, method, params }),
    signal: AbortSignal.timeout(15000),
  });
async function rpc(method, args) {
  const response = await mcp(method, args);
  assert.equal(
    response.status,
    200,
    await (response.ok ? Promise.resolve('') : response.clone().text()),
  );
  const value = await response.json();
  assert.ok(value.result, JSON.stringify(value.error));
  return value.result;
}
const call = (name, args = {}) => rpc('tools/call', { name, arguments: args });

function provider(ident) {
  const socket = new WebSocket('ws://127.0.0.1:' + ws + '/ws', 'wamp.2.json');
  let next = 0;
  const pending = new Map();
  const methods = new Map();
  const textMethods = ['text.write', 'text.read', 'text.update'];
  let textContent = '';
  const send = (data) => socket.send(JSON.stringify(data));
  function exchange(code, uri, kwargs) {
    return new Promise((resolve) => {
      const id = ++next;
      const frame = [code, id, {}, uri];
      if (kwargs) frame.push([], kwargs);
      pending.set(id, resolve);
      send(frame);
    });
  }
  let changes = 0;
  let welcome;
  let greeted;
  socket.onopen = () => send([1, 'prg', { roles: { callee: {}, caller: {} } }]);
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message[0] === 2) return greeted(message);
    if (message[0] === 68) {
      const method = methods.get(message[2]);
      if (method === 'resource.list') {
        send([
          70,
          message[1],
          {},
          [
            {
              offset: 0,
              total: 1,
              next_offset: null,
              resources: [
                {
                  resource_id: 'folder:1',
                  name: 'Sample',
                  type: 'folder',
                  size: null,
                  modified_at: null,
                },
              ],
            },
          ],
        ]);
      } else if (textMethods.includes(method)) {
        const input = message[5];
        if (method === 'text.write' && input.filename === 'exists.txt') {
          send([8, 68, message[1], {}, 'prg.error.file_conflict']);
          return;
        }
        if (method !== 'text.read') textContent = input.content_b64;
        const file = {
          file_id: '42',
          filename: '验收.md',
          size: Buffer.from(textContent, 'base64').length,
        };
        const reply =
          method === 'text.read'
            ? { ...file, content_b64: textContent }
            : {
                ...file,
                result: method === 'text.write' ? 'created' : 'updated',
              };
        send([70, message[1], {}, [reply]]);
      } else {
        changes++;
        if (message[5].id === '2')
          send([8, 68, message[1], {}, 'prg.error.provider_operation_failed']);
        else if (message[5].id === '3')
          send([8, 68, message[1], {}, 'prg.error.outcome_unknown']);
        else send([70, message[1], {}, [{ ok: true }]]);
      }
      return;
    }
    const id = message[0] === 8 ? message[2] : message[1];
    pending.get(id)?.(message);
    pending.delete(id);
  };
  welcome = new Promise((resolve, reject) => {
    greeted = resolve;
    socket.onerror = reject;
  });
  return {
    close: () => socket.close(),
    changes: () => changes,
    reserve: () => exchange(48, 'prg.system.api.reserve'),
    pause: () => exchange(48, 'prg.system.api.pause'),
    async ready() {
      await welcome;
      const capabilities = ['resource.list', 'file.move', ...textMethods];
      for (const name of capabilities) {
        const message = await exchange(
          64,
          'prg.provider.' + ident + '.' + name,
        );
        assert.equal(message[0], 65);
        methods.set(message[2], name);
      }
      assert.equal(
        (
          await exchange(48, 'prg.provider.register', {
            provider_id: ident,
            instance_id: 'fixture',
            provider_type: 'cloud115',
            display_name: 'Fixture',
            host_id: 'test',
            version: '1',
            protocol_version: 1,
            capabilities,
          })
        )[0],
        50,
      );
    },
  };
}

let first;
let second;
try {
  await once(child, 'spawn');
  let listening = false;
  for (let attempt = 0; attempt < 80 && child.exitCode === null; attempt++) {
    listening = await fetch(base + '/healthz', {
      signal: AbortSignal.timeout(400),
    }).then(
      (reply) => reply.ok,
      () => false,
    );
    if (listening) break;
    await sleep(50);
  }
  assert.ok(listening, 'cloud-server listeners started');
  const anonymous = await mcp('tools/list', {}, null);
  assert.equal(anonymous.status, 401);
  assert.match(anonymous.headers.get('www-authenticate'), /resource_metadata/);
  for (const claims of [
    { aud: 'https://unrelated.example' },
    { client_id: 'mail-chatgpt' },
    { exp: now - 1 },
    { preferred_username: 'another-user' },
    { iss: 'https://unrelated.example' },
  ])
    assert.equal((await mcp('tools/list', {}, token(claims))).status, 401);
  assert.equal(
    (await mcp('tools/list', {}, token({ scope: 'openid' }))).status,
    403,
  );
  const initialized = await rpc('initialize', {
    protocolVersion: '2025-11-25',
    clientInfo: { name: 'fixture', version: '1' },
    capabilities: {},
  });
  assert.equal(initialized.serverInfo.name, 'Cloud115');
  const tools = (await rpc('tools/list', {})).tools;
  assert.equal(tools.length, 31);
  for (const name of ['write_text_file', 'read_text_file', 'update_text_file'])
    assert.ok(tools.some((tool) => tool.name === name));
  assert.equal(
    tools.find((tool) => tool.name === 'delete_files').annotations.readOnlyHint,
    false,
  );
  assert.equal(
    (await call('list_providers')).structuredContent.providers.length,
    0,
  );
  first = provider('cloud115.fixture');
  second = provider('cloud115.other');
  await Promise.all([first.ready(), second.ready()]);
  assert.equal(
    (await call('list_providers')).structuredContent.providers.length,
    2,
  );
  const directory = await call('list_files', {
    provider_id: 'cloud115.fixture',
  });
  assert.equal(directory.structuredContent.items[0].name, 'Sample');
  const sample = '\ufeff中文\r\nEnglish\n';
  const providerArgs = { provider_id: 'cloud115.fixture' };
  assert.equal(
    (
      await call('write_text_file', {
        ...providerArgs,
        filename: '验收.md',
        content: sample,
      })
    ).structuredContent.result,
    'created',
  );
  assert.equal(
    (
      await call('read_text_file', {
        ...providerArgs,
        file_id: '42',
      })
    ).structuredContent.content,
    sample,
  );
  const max = 1024 * 1024;
  const escaped = '\u0000'.repeat(max);
  assert.equal(
    (
      await call('update_text_file', {
        ...providerArgs,
        file_id: '42',
        content: escaped,
      })
    ).structuredContent.size,
    max,
  );
  const readBack = (
    await call('read_text_file', {
      ...providerArgs,
      file_id: '42',
    })
  ).structuredContent.content;
  assert.ok(readBack === escaped);
  for (const [filename, content, code] of [
    ['exists.txt', sample, 'file_conflict'],
    ['too-large.txt', 'a'.repeat(max + 1), 'text_too_large'],
  ]) {
    const response = await mcp('tools/call', {
      name: 'write_text_file',
      arguments: {
        ...providerArgs,
        filename,
        content,
      },
    });
    const body = await response.json();
    assert.ok(JSON.stringify(body).includes(code), code);
  }
  const partial = await call('move_files', {
    provider_id: 'cloud115.fixture',
    ids: ['1', '2', '3', '4'],
    directory_id: '9',
  });
  assert.equal(partial.structuredContent.status, 'partial');
  assert.deepEqual(
    partial.structuredContent.items.map((item) => item.status),
    ['ok', 'failed', 'outcome_unknown', 'not_attempted'],
  );
  assert.equal(first.changes(), 3);
  const grants = (await Promise.all([first.reserve(), second.reserve()])).map(
    (frame) => frame[3][0].retry_ms,
  );
  assert.equal(grants.filter((wait) => wait === 0).length, 1);
  await sleep(110);
  assert.equal((await second.reserve())[3][0].retry_ms, 0);
  await first.pause();
  assert.equal((await second.reserve())[4], 'prg.error.rate_limited');
  console.log(
    'PASS: one cloud-server, OAuth claims and scope, internal PRG routing, two providers, partial writes without replay, shared rate limit and cooldown',
  );
} finally {
  first?.close();
  second?.close();
  if (child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  }
  await new Promise((done) => jwks.close(done));
}
