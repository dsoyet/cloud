import test from 'node:test';
import assert from 'node:assert/strict';
import { localSubtitles } from '../lib/local-subtitles.ts';
const video = 'movie.part2.mp4';
const signal = new AbortController().signal;
function file(name: string, text: string) {
  return {
    name,
    getFile: async () => new File([text], name),
  } as FileSystemFileHandle;
}
const srt = '1\n00:00:01,000 --> 00:00:02,000\n';
const plain = file('movie.part2.ja.whisperjav.srt', srt + 'original');
const cn = file('movie.part2.ja.whisperjav.CHINESE.SRT', srt + '中文');
const project = file(
  'movie.part2.ja.whisperjav.subtrans',
  JSON.stringify({
    scenes: [
      { batches: [{ translated: [{ start: 1, end: 2, content: '译文' }] }] },
    ],
  }),
);
test('prefer Chinese SRT and respect the full video stem', async () => {
  const wrong = file('movie.part20.chinese.srt', srt + 'wrong');
  assert.deepEqual(
    await localSubtitles(video, [wrong, plain, project, cn], signal),
    [{ start: 1, end: 2, text: '中文' }],
  );
  assert.deepEqual(await localSubtitles(video, [wrong], signal), []);
});
test('fall back to Subtrans translation, then original SRT', async () => {
  const bad = file(cn.name, 'invalid');
  assert.equal(
    (await localSubtitles(video, [bad, plain, project], signal))[0]?.text,
    '译文',
  );
  assert.equal(
    (
      await localSubtitles(video, [bad, plain, file(project.name, '{')], signal)
    )[0]?.text,
    'original',
  );
  assert.deepEqual(await localSubtitles(video, [cn], AbortSignal.abort()), []);
});
