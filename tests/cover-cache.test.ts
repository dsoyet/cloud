import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coverIdentity, reclaimBytes } from '../lib/cover-cache.ts';

test('uses a stable file ID and path for both old and current CDN cover routes', () => {
  const path = '/' + 'a'.repeat(32);
  const url = 'https://cdnimg.115.com' + path;
  assert.deepEqual(coverIdentity('41', url + '?signature=first'), {
    fid: '41',
    key: path,
    url: url + '?signature=first',
  });
  assert.equal(coverIdentity('41', url + '?signature=renewed')?.key, path);
  assert.equal(
    coverIdentity('41', url + '/1234abcd/cover/fixture.jpg?signature=one')?.key,
    coverIdentity(
      '41',
      'https://cdnimg.115.com/' +
        'b'.repeat(32) +
        '/abcdef12/cover/fixture.jpg?signature=two',
    )?.key,
  );
  assert.equal(
    coverIdentity('41', url + '/123/cover.jpg')?.key,
    path + '/123/cover.jpg',
  );
  assert.equal(
    coverIdentity('41', 'https://cdnimg.115.com/thumb/example.jpg')?.key,
    '/thumb/example.jpg',
  );
  assert.equal(
    coverIdentity('41', 'https://cdnimg.115.com/cover/example.jpg')?.key,
    '/cover/example.jpg',
  );
  assert.equal(coverIdentity('0', url), undefined);
  assert.equal(
    coverIdentity('41', 'https://cdnimg.115.com.evil.test' + path),
    undefined,
  );
  assert.equal(
    coverIdentity('41', 'https://cdnimg.115.com/settings'),
    undefined,
  );
});

test('reclaims only under storage pressure, independent of absolute cache size', () => {
  const gib = 1024 ** 3;
  assert.equal(reclaimBytes({}, gib), 0);
  assert.equal(reclaimBytes({ usage: 4 * gib, quota: 10 * gib }, gib), 0);
  assert.equal(reclaimBytes({ usage: 97, quota: 100 }, 1), 1);
  assert.equal(reclaimBytes({ usage: 99, quota: 100 }, 5), 5);
  assert.equal(reclaimBytes({ usage: 99, quota: 100 }, 101), 0);
});
