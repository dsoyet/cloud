import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assessCover, candidateFractions } from '../lib/cover-quality.ts';

function sample(...levels: number[]) {
  return assessCover(
    new Uint8ClampedArray(levels.flatMap((y) => [y, y, y, 255])),
  );
}

test('cover selection rejects black, near-black, mostly black and blank samples', () => {
  assert.deepEqual(candidateFractions, [0.3, 0.5, 0.7, 0.15, 0.85]);
  for (const value of [
    sample(0),
    sample(0, 10, 20, 30),
    sample(...Array(9).fill(0), 255),
    sample(250, 252, 255),
  ]) {
    assert.equal(value.valid, false);
  }
  assert.ok(sample(30, 100, 200).valid);
});

test('fallback prefers a dim scene with detail over black or blank white', () => {
  const dim = sample(0, 10, 20, 30);
  assert.ok(dim.score > sample(0).score);
  assert.ok(dim.score > sample(255).score);
});
