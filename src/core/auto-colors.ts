// ─── Automatic Color Count Detection ────────────────────────────────
// Uses the elbow method on median-cut reconstruction error in LAB space
// to find the optimal number of colors for a given image.

import type { RGB } from './types';
import { rgbToLab, labDistance } from './color-utils';
import { medianCut } from './quantizer';

/** Number of sample k-values to evaluate */
const EVAL_STEPS = [3, 4, 5, 6, 8, 10, 12, 14, 16, 20, 24, 30, 40, 50, 64];

/** How many pixels to sample for analysis (increased for better accuracy) */
const SAMPLE_COUNT = 3000;

/**
 * Analyze an image and return the optimal number of colors for paint-by-numbers.
 *
 * Algorithm:
 * 1. Sample pixels uniformly from the image
 * 2. Convert to CIELAB color space
 * 3. Run median-cut quantization at several k values
 * 4. Compute mean reconstruction error (LAB distance) for each k
 * 5. Find the "elbow" — the point where adding more colors gives diminishing returns
 *
 * @param data   RGBA pixel data
 * @param width  Image width
 * @param height Image height
 * @returns Recommended number of colors (8–64). A 1.3× bias pushes the
 *          mathematically-optimal elbow toward richer palettes suitable
 *          for paint-by-numbers aesthetics.
 */
export function analyzeColorComplexity(
  data: Uint8ClampedArray,
  width: number,
  height: number
): number {
  const pixelCount = width * height;

  // 1. Sample pixels uniformly into a compact Float32Array triple — no per-pixel
  //    object allocation. Capacity is SAMPLE_COUNT to bound memory.
  const step = Math.max(1, Math.floor(pixelCount / SAMPLE_COUNT));
  const samplesR = new Float32Array(SAMPLE_COUNT);
  const samplesG = new Float32Array(SAMPLE_COUNT);
  const samplesB = new Float32Array(SAMPLE_COUNT);
  const sampleLab = new Float32Array(SAMPLE_COUNT * 3);
  let sampleCount = 0;

  for (let i = 0; i < pixelCount; i += step) {
    const o = i * 4;
    if (data[o + 3] > 128) {
      const r = data[o];
      const g = data[o + 1];
      const b = data[o + 2];
      samplesR[sampleCount] = r;
      samplesG[sampleCount] = g;
      samplesB[sampleCount] = b;
      const lab = rgbToLab({ r, g, b });
      const lo = sampleCount * 3;
      sampleLab[lo] = lab.l;
      sampleLab[lo + 1] = lab.a;
      sampleLab[lo + 2] = lab.b;
      sampleCount++;
      if (sampleCount >= SAMPLE_COUNT) break;
    }
  }

  if (sampleCount < 10) return 3;

  // 2. Evaluate median-cut error at each k
  const errors: Array<{ k: number; error: number }> = [];

  for (const k of EVAL_STEPS) {
    const palette = medianCut(samplesR, samplesG, samplesB, sampleCount, k);
    const labPalette = palette.map(rgbToLab);

    // Compute mean LAB distance from each sample to nearest palette color
    let totalDist = 0;
    for (let i = 0; i < sampleCount; i++) {
      const lo = i * 3;
      const lL = sampleLab[lo];
      const lA = sampleLab[lo + 1];
      const lB = sampleLab[lo + 2];
      let minDist = Infinity;
      for (const pl of labPalette) {
        const dl = lL - pl.l;
        const da = lA - pl.a;
        const db = lB - pl.b;
        const d = Math.sqrt(dl * dl + da * da + db * db);
        if (d < minDist) minDist = d;
      }
      totalDist += minDist;
    }

    errors.push({ k, error: totalDist / sampleCount });
  }

  // 3. Find the elbow point and apply a 1.3× bias so the palette is
  //    richer than the mathematical optimum — paint-by-numbers benefits
  //    from more colours visually even when the reconstruction error
  //    curve has already flattened.
  const elbowK = findElbow(errors);
  const biasedK = Math.ceil(elbowK * 1.3);

  return Math.max(8, Math.min(64, biasedK));
}



/**
 * Find the "elbow" in the error curve using maximum curvature method.
 *
 * Normalizes the curve to [0,1] on both axes, then finds the point
 * with maximum perpendicular distance from the line connecting
 * the first and last points.
 */
function findElbow(errors: Array<{ k: number; error: number }>): number {
  if (errors.length < 3) return errors[errors.length - 1]?.k ?? 8;

  const n = errors.length;
  const eMin = errors[n - 1].error;
  const eMax = errors[0].error;
  const eRange = eMax - eMin;

  if (eRange < 0.001) return errors[Math.floor(n / 2)].k; // flat curve → pick middle

  // Normalize to [0, 1]
  const normX = errors.map((_, i) => i / (n - 1));
  const normY = errors.map(e => (e.error - eMin) / eRange);

  // Line from first to last point: y = 0 + (1 - 0) * (x - 0) / (1 - 0) simplified
  // Actually: from (0, normY[0]) to (1, normY[n-1]) = (0, 1) to (1, 0)
  // Point-to-line distance for y = -x + 1 → |x + y - 1| / sqrt(2)
  const sqrt2 = Math.sqrt(2);
  let maxDist = -1;
  let elbowIdx = 0;

  for (let i = 0; i < n; i++) {
    const dist = Math.abs(normX[i] + normY[i] - 1) / sqrt2;
    if (dist > maxDist) {
      maxDist = dist;
      elbowIdx = i;
    }
  }

  // If the elbow is at the very start or end, nudge toward center
  if (elbowIdx === 0) elbowIdx = 1;
  if (elbowIdx === n - 1) elbowIdx = n - 2;

  return errors[elbowIdx].k;
}
