import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  findSubtitle,
  legacyPlayback,
  loadPlaylist,
  mediaUrl,
  parseSRT,
  readSubtitle,
  readVideo,
  usesStereo,
} from '../lib/playback.ts';
import type { FileItem, PageData } from '../lib/model.ts';

const item = (name: string, pc: string, iv = 1): FileItem => ({
  n: name,
  pc,
  iv,
  ec: 0,
  fid: '1',
});
const page = (data: FileItem[], count = data.length): PageData => ({
  data,
  count,
  path: [],
});

test('keeps the tuned camera, stereo cutoffs, seek cadence and HLS buffers', () => {
  assert.equal(legacyPlayback.fov, 1.465);
  assert.equal(legacyPlayback.minZ, 0.1);
  assert.equal(legacyPlayback.seekSeconds, 60);
  assert.equal(legacyPlayback.seekRepeatMs, 150);
  assert.equal(legacyPlayback.hls.maxBufferLength, 2);
  assert.equal(legacyPlayback.hls.maxMaxBufferLength, 2);
  assert.equal(legacyPlayback.hls.fragLoadingRetryDelay, 300);
  assert.deepEqual(
    [1920, 1944, 2160, 2376].map((width) => usesStereo(width, 1080)),
    [false, false, true, false],
  );
});

test('requests legacy video data only from the 115 endpoint and preserves signed URLs', async () => {
  const url = 'https://115.com/video/demo.m3u8?ticket=fixture';
  assert.equal(mediaUrl('http://115.com/video/demo.m3u8?ticket=fixture'), url);
  assert.equal(mediaUrl('https://115.com.evil.test/demo.m3u8'), '');
  assert.equal(mediaUrl('https://115.com:9934/demo.m3u8'), '');
  const mocked: typeof fetch = async (input, init) => {
    assert.equal(
      String(input),
      'https://webapi.115.com/files/video?pickcode=Safe123',
    );
    assert.equal(init?.credentials, 'include');
    return Response.json({
      state: true,
      video_url: url,
      file_name: 'Clip.mp4',
      parent_id: 12,
    });
  };
  assert.deepEqual(await readVideo('Safe123', mocked), {
    video_url: url,
    file_name: 'Clip.mp4',
    parent_id: '12',
  });
  await assert.rejects(readVideo('../escape', mocked), /标识无效/);
  await assert.rejects(
    readVideo('Safe123', async () =>
      Response.json({ state: false, code: 911 }),
    ),
    /官方播放器/,
  );
});

test('paginates the directory of videos and preserves natural sort order', async () => {
  const offsets: number[] = [];
  const playlist = await loadPlaylist('42', async (cid, offset, limit) => {
    assert.equal(cid, '42');
    assert.equal(limit, 100);
    offsets.push(offset);
    return offset === 0
      ? page([item('Clip10', 'C10'), item('Other', 'Srt', 0)], 4)
      : page([item('Clip2', 'C2'), item('Clip1', 'C1')], 4);
  });
  assert.deepEqual(offsets, [0, 2]);
  assert.deepEqual(
    playlist.map((track) => track.pickcode),
    ['C1', 'C2', 'C10'],
  );
});

test('finds a matching SRT inside the legacy same-name subdirectory and reads it through the worker', async () => {
  const signal = new AbortController().signal;
  const folder: FileItem = { n: 'Clip', cid: '9', iv: 0, ec: 0 };
  const picked = await findSubtitle(
    'CLIP.mp4',
    '2',
    '2',
    async (cid) =>
      cid === '2'
        ? page([item('Clip.ass', 'Ass123', 0), folder])
        : page([item('Clip.zh.srt', 'Sub123', 0)]),
    signal,
  );
  assert.equal(picked, 'Sub123');
  const srt = '1\r\n00:00:00,120 --> 00:00:01,800\r\n<b>第一句</b>\r\n';
  const requests: string[] = [];
  const request: typeof fetch = async (url) => {
    requests.push(String(url));
    return requests.length === 1
      ? Response.json({ file_url: 'https://cdnfhnfile.115cdn.net/subtitle' })
      : new Response(srt);
  };
  const content = await readSubtitle(picked!, request);
  assert.deepEqual(parseSRT(content ?? ''), [
    { start: 0.12, end: 1.8, text: '第一句' },
  ]);
  assert.deepEqual(requests, [
    'https://webapi.115.com/files/download?pickcode=Sub123',
    'https://cdnfhnfile.115cdn.net/subtitle',
  ]);
});
