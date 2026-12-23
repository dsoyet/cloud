export const candidateFractions = [0.3, 0.5, 0.7, 0.15, 0.85] as const;

export function assessCover(pixels: Uint8ClampedArray) {
  let total = 0,
    squares = 0,
    black = 0;
  const count = pixels.length / 4;
  for (let i = 0; i < pixels.length; i += 4) {
    const y =
      0.2126 * pixels[i]! + 0.7152 * pixels[i + 1]! + 0.0722 * pixels[i + 2]!;
    total += y;
    squares += y * y;
    if (y < 18) black++;
  }
  const mean = total / count;
  const variance = Math.max(0, squares / count - mean * mean);
  const dark = black / count;
  // Prefer visible detail over a bright blank frame when no sample passes.
  return {
    valid: mean >= 24 && dark < 0.9 && variance >= 64,
    score: (1 - dark) * Math.sqrt(variance) + Math.min(mean, 128) / 128,
  };
}
