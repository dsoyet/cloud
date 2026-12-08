import assert from 'node:assert/strict';
import { test } from 'node:test';
import { driveOperation, PrgError } from '../lib/prg/operations.ts';

const signal = new AbortController().signal;
const noPause = async () => {};
const args = { id: 'file:31', directory_id: 'folder:12' };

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
