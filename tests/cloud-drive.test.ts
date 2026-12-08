import assert from 'node:assert/strict';
import { test } from 'node:test';
import { driveOperation, PrgError } from '../lib/prg/operations.ts';

const signal = new AbortController().signal;
const noPause = async () => {};
const args = { id: 'file:31', directory_id: 'folder:12' };

test('checks text filename conflicts and rejects excess UTF-8 bytes before upload', async () => {
  const filename = '中文.md';
  const input = {
    filename,
    content_b64: Buffer.from('空\n').toString('base64'),
  };
  let requests = 0;
  const request: typeof fetch = async (url) => {
    requests++;
    assert.equal(new URL(String(url)).pathname, '/files');
    return Response.json({
      state: true,
      data: [{ fid: '31', cid: '0', n: filename }],
      count: 1,
    });
  };
  await assert.rejects(
    driveOperation('text.write', input, signal, request, noPause),
    {
      message: 'prg.error.file_conflict',
    },
  );
  await assert.rejects(
    driveOperation(
      'text.write',
      {
        ...input,
        content_b64: Buffer.from('中'.repeat(349526)).toString('base64'),
      },
      signal,
      request,
      noPause,
    ),
    {
      message: 'prg.error.text_too_large',
    },
  );
  assert.equal(requests, 1);
});

test('an unconfirmed staged upload never renames or trashes the original', async () => {
  const entry = {
    fid: '31',
    aid: 1,
    cid: '0',
    n: 'keep.txt',
    s: 3,
    pc: 'Example',
  };
  const requests: string[] = [];
  const request: typeof fetch = async (target, options) => {
    const url = new URL(String(target));
    requests.push(url.pathname);
    switch (url.pathname) {
      case '/files/get_info':
      case '/files':
        return Response.json({ state: true, data: [entry], count: 1 });
      case '/files/download':
        return Response.json({
          state: true,
          file_id: '31',
          file_size: 3,
          file_url: 'https://cdnfhnfile.115.com/original',
        });
      case '/original':
        return new Response('old');
      case '/3.0/sampleinitupload.php':
        return Response.json({
          host: 'https://fhnfile.oss-cn-shenzhen.aliyuncs.com',
          object: 'fixture',
          policy: 'fixture',
          accessid: 'fixture',
          callback: 'fixture',
          signature: 'fixture',
        });
      case '/': {
        assert.equal(options?.credentials, 'omit');
        const form = options?.body as FormData;
        assert.equal(await (form.get('file') as File).text(), 'new');
        throw new Error('Fixture simulates a lost upload callback');
      }
      default:
        throw new Error('Unexpected request ' + url.pathname);
    }
  };
  await assert.rejects(
    driveOperation(
      'text.update',
      {
        file_id: '31',
        content_b64: Buffer.from('new').toString('base64'),
      },
      signal,
      request,
      noPause,
    ),
    {
      message: 'prg.error.outcome_unknown',
    },
  );
  assert.deepEqual(requests, [
    '/files/get_info',
    '/files/download',
    '/original',
    '/files',
    '/3.0/sampleinitupload.php',
    '/',
  ]);
});

test('accepts an empty recycle bin with no entries array', async () => {
  const output = await driveOperation(
    'recycle.list',
    {},
    signal,
    async () => Response.json({ state: true, count: '0', rb_pass: 0 }),
    noPause,
  );
  assert.deepEqual(output, { items: [], count: '0' });
});

test('checks the destination and explicitly retains both items when moving', async () => {
  const calls: string[] = [];
  const result = await driveOperation(
    'file.move',
    args,
    signal,
    async (url, request) => {
      calls.push(new URL(String(url)).pathname);
      if (request?.method === 'GET')
        return Response.json({
          state: true,
          data: [],
          count: 0,
          path: [{ cid: '12', name: 'Test' }],
        });
      const form = request?.body as URLSearchParams;
      assert.equal(form.get('pid'), '12');
      assert.deepEqual(JSON.parse(form.get('conflict_policy')!), {
        '31': { action: 'keep_both' },
      });
      return Response.json({ state: true });
    },
    noPause,
  );
  assert.deepEqual(calls, ['/files', '/files/move']);
  assert.deepEqual(result, { ok: true });
});

test('never retries an ambiguous write and only sends deletion to recycle bin', async () => {
  let count = 0;
  await assert.rejects(
    driveOperation(
      'file.trash',
      { id: '31' },
      signal,
      async (url, request) => {
        count++;
        assert.equal(new URL(String(url)).pathname, '/rb/delete');
        assert.equal(request?.method, 'POST');
        throw new Error('lost reply');
      },
      noPause,
    ),
    (error) =>
      error instanceof PrgError && error.uri === 'prg.error.outcome_unknown',
  );
  assert.equal(count, 1);
});

test('retries a read once, filters returned metadata and pauses on upstream risk code', async () => {
  let requests = 0;
  const output = await driveOperation(
    'file.info',
    { id: '31' },
    signal,
    async () => {
      if (++requests === 1) throw new Error('network');
      return Response.json({
        state: true,
        data: [
          {
            file_id: '31',
            file_name: 'example',
            download_url: 'https://test.invalid/',
            cookie: 'fixture',
          },
        ],
      });
    },
    noPause,
  );
  assert.equal(requests, 2);
  assert.deepEqual(output, { file_id: '31', file_name: 'example' });

  let pauses = 0;
  await assert.rejects(
    driveOperation(
      'label.list',
      {},
      signal,
      async () => Response.json({ state: false, errno: 911 }),
      async () => {
        pauses++;
      },
    ),
    (error) =>
      error instanceof PrgError && error.uri === 'prg.error.rate_limited',
  );
  assert.equal(pauses, 1);
});
