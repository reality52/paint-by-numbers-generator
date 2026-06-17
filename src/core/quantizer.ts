// ─── K-Means++ Color Quantizer ───────────────────────────────────
//
// Memory compact layout: every sampled pixel is stored as three plain
// floats (pixR/pixG/pixB) instead of an `{r,g,b}` object. This removes
// ~540 MB of V8 object overhead on a 4800×3195 image (15 M pixels).
//
// Palette initialisation uses k-means++ (probabilistic spreading in
// CIELAB space), which gives better cluster coverage than median-cut,
// especially with larger palettes (30+ colours). The initial centroids
// are followed by 3 Lloyd iterations on the full pixel set.
//
// `medianCut()` is kept for auto-colors analysis (elbow-detection on
// small samples) and `refinePalette()` for external callers.

import type { RGB } from './types';
import { rgbToLab, labDistance } from './color-utils';

/** Progress callback (fraction in [0, 1]). */
export type ProgressFn = (frac: number) => void;

/**
 * Quantize an image to `numColors` via k-means++ initialization followed
 * by 3 Lloyd iterations in CIELAB space. Combines what was previously
 * median-cut + refinePalette into a single pass with better initial spread.
 */
export function quantizeColors(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  numColors: number,
  useDithering: boolean,
  onProgress?: ProgressFn,
  labBuf?: Float32Array
): { palette: RGB[]; indexed: Uint16Array } {
  const pixelCount = width * height;

  // Sample all opaque pixels into three Float32Arrays.
  onProgress?.(0.0);
  const pixR = new Float32Array(pixelCount);
  const pixG = new Float32Array(pixelCount);
  const pixB = new Float32Array(pixelCount);
  let sampled = 0;
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    if (data[o + 3] > 128) {
      pixR[sampled] = data[o];
      pixG[sampled] = data[o + 1];
      pixB[sampled] = data[o + 2];
      sampled++;
    }
  }

  if (sampled === 0) {
    return { palette: [], indexed: new Uint16Array(pixelCount) };
  }

  // ── 1. k-means++ initialisation on an adaptive subsample ─────────
  // Scale sample size with image area so large photos (>4000 px wide)
  // get more coverage. Floor 5000, ceil pixelCount/400, cap 20000.
  onProgress?.(0.05);
  const initSampleSize = Math.min(
    Math.max(5000, Math.ceil(pixelCount / 400)),
    20000,
    sampled
  );
  const initR = new Float32Array(initSampleSize);
  const initG = new Float32Array(initSampleSize);
  const initB = new Float32Array(initSampleSize);
  // Random-offset uniform subsample to avoid bias on periodic content
  const step = Math.max(1, Math.floor(sampled / initSampleSize));
  const offset = Math.floor(Math.random() * step);
  let si = 0;
  for (let i = offset; i < sampled && si < initSampleSize; i += step) {
    initR[si] = pixR[i];
    initG[si] = pixG[i];
    initB[si] = pixB[i];
    si++;
  }
  const actualInit = si;

  let palette = kMeansPlusPlusInit(initR, initG, initB, actualInit, numColors);
  onProgress?.(0.12);

  // ── 2. Lloyd iterations (k-means) on all pixels ─────────────────
  const KM_ITERS = 3;
  const indexed = new Uint16Array(pixelCount);
  const PROGRESS_EVERY_ROWS = Math.max(1, Math.floor(height / 50));

  for (let iter = 0; iter < KM_ITERS; iter++) {
    const labPalette = palette.map(rgbToLab);

    // Accumulate sums for centroid update
    const sums = Array.from({ length: numColors }, () => ({ r: 0, g: 0, b: 0, count: 0 }));

    for (let y = 0; y < height; y++) {
      const rowStart = y * width;
      for (let x = 0; x < width; x++) {
        const i = rowStart + x;
        const o = i * 4;
        const pr = data[o], pg = data[o + 1], pb = data[o + 2];
        let bestIdx = 0;
        let bestDist = Infinity;
        if (labBuf) {
          const lo = i * 3;
          const plL = labBuf[lo];
          const plA = labBuf[lo + 1];
          const plB = labBuf[lo + 2];
          for (let j = 0; j < labPalette.length; j++) {
            const dl = plL - labPalette[j].l;
            const da = plA - labPalette[j].a;
            const db = plB - labPalette[j].b;
            const d = dl * dl + da * da + db * db;
            if (d < bestDist) {
              bestDist = d;
              bestIdx = j;
            }
          }
        } else {
          const pl = rgbToLab({ r: pr, g: pg, b: pb });
          for (let j = 0; j < labPalette.length; j++) {
            const dl = pl.l - labPalette[j].l;
            const da = pl.a - labPalette[j].a;
            const db = pl.b - labPalette[j].b;
            const d = dl * dl + da * da + db * db;
            if (d < bestDist) {
              bestDist = d;
              bestIdx = j;
            }
          }
        }
        sums[bestIdx].r += pr;
        sums[bestIdx].g += pg;
        sums[bestIdx].b += pb;
        sums[bestIdx].count++;
      }
      if (y % PROGRESS_EVERY_ROWS === 0) {
        onProgress?.(0.12 + ((iter + y / height) / KM_ITERS) * 0.18);
      }
    }

    // Update palette
    const newPalette: RGB[] = [];
    for (let j = 0; j < numColors; j++) {
      if (sums[j].count > 0) {
        newPalette.push({
          r: Math.round(sums[j].r / sums[j].count),
          g: Math.round(sums[j].g / sums[j].count),
          b: Math.round(sums[j].b / sums[j].count),
        });
      } else {
        newPalette.push(palette[j]);
      }
    }
    palette = newPalette;

    // Progress: 0.12 → 0.30 over the iterations
    onProgress?.(0.12 + ((iter + 1) / KM_ITERS) * 0.18);
  }

  // ── 3. Final assignment pass (dithering or nearest-neighbour) ───
  if (useDithering) {
    const labPalette = palette.map(rgbToLab);
    ditherFloydSteinberg(
      data, width, height, palette, labPalette, indexed,
      (row) => {
        if (row % PROGRESS_EVERY_ROWS === 0) {
          onProgress?.(0.30 + 0.70 * (row / height));
        }
      }
    );
  } else {
    // Clean assignment using final converged palette
    const finalLab = palette.map(rgbToLab);
    for (let y = 0; y < height; y++) {
      const rowStart = y * width;
      for (let x = 0; x < width; x++) {
        const i = rowStart + x;
        const o = i * 4;
        let bestIdx = 0;
        let bestDist = Infinity;
        if (labBuf) {
          const lo = i * 3;
          for (let j = 0; j < finalLab.length; j++) {
            const dl = labBuf[lo] - finalLab[j].l;
            const da = labBuf[lo + 1] - finalLab[j].a;
            const db = labBuf[lo + 2] - finalLab[j].b;
            const d = Math.sqrt(dl * dl + da * da + db * db);
            if (d < bestDist) {
              bestDist = d;
              bestIdx = j;
            }
          }
        } else {
          const pl = rgbToLab({ r: data[o], g: data[o + 1], b: data[o + 2] });
          for (let j = 0; j < finalLab.length; j++) {
            const d = labDistance(pl, finalLab[j]);
            if (d < bestDist) {
              bestDist = d;
              bestIdx = j;
            }
          }
        }
        indexed[i] = bestIdx;
      }
      if (y % PROGRESS_EVERY_ROWS === 0) {
        onProgress?.(0.30 + 0.70 * (y / height));
      }
    }
  }

  onProgress?.(1.0);
  return { palette, indexed };
}

/**
 * K-means++ centroid initialisation on a compact RGB sample.
 *
 * Picks K centroids with probability proportional to squared CIELAB
 * distance from the nearest already-chosen centroid, which yields
 * better spread than the older median-cut split strategy.
 *
 * `count` is the number of valid entries in the three arrays.
 */
function kMeansPlusPlusInit(
  pixR: Float32Array,
  pixG: Float32Array,
  pixB: Float32Array,
  count: number,
  K: number
): RGB[] {
  if (count === 0) return [{ r: 128, g: 128, b: 128 }];

  // Single-pass LAB conversion for the sample
  const lab = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const c = rgbToLab({ r: pixR[i], g: pixG[i], b: pixB[i] });
    lab[i * 3]     = c.l;
    lab[i * 3 + 1] = c.a;
    lab[i * 3 + 2] = c.b;
  }

  // Squared distances to nearest centroid (initially all Infinity)
  const minDist2 = new Float32Array(count).fill(Infinity);
  const centroids: RGB[] = [];

  // Helper: squared Euclidean distance in LAB between two sample indices
  const sqDist = (ai: number, bi: number): number => {
    const ao = ai * 3, bo = bi * 3;
    const dl = lab[ao] - lab[bo];
    const da = lab[ao + 1] - lab[bo + 1];
    const db = lab[ao + 2] - lab[bo + 2];
    return dl * dl + da * da + db * db;
  };

  // 1. Pick first centroid uniformly at random
  const firstIdx = Math.floor(Math.random() * count);
  centroids.push({ r: Math.round(pixR[firstIdx]), g: Math.round(pixG[firstIdx]), b: Math.round(pixB[firstIdx]) });

  for (let i = 0; i < count; i++) {
    minDist2[i] = sqDist(i, firstIdx);
  }

  // 2. Pick remaining centroids
  while (centroids.length < K && centroids.length < count) {
    // Sum all current min-dist-squared values
    let total = 0;
    for (let i = 0; i < count; i++) total += minDist2[i];

    if (total < 1e-12) break; // degenerate: all remaining points coincide

    // Weighted random choice
    const threshold = Math.random() * total;
    let accum = 0;
    let chosen = count - 1;
    for (let i = 0; i < count; i++) {
      accum += minDist2[i];
      if (accum >= threshold) { chosen = i; break; }
    }

    centroids.push({ r: Math.round(pixR[chosen]), g: Math.round(pixG[chosen]), b: Math.round(pixB[chosen]) });

    // Update minDist2 against the new centroid
    for (let i = 0; i < count; i++) {
      const d = sqDist(i, chosen);
      if (d < minDist2[i]) minDist2[i] = d;
    }
  }

  // Pad with last centroid if we couldn't pick K distinct ones
  while (centroids.length < K) {
    centroids.push({ ...centroids[centroids.length - 1] });
  }

  return centroids;
}

/**
 * Median-cut algorithm on a compact pixel representation.
 * Buckets are `(start, end)` index ranges into a shared Uint32Array —
 * splits never copy pixel data, instead they re-arrange the index
 * buffer via counting sort by the dominant axis.
 *
 * @param pixR/pixG/pixB  Float32Arrays of length >= count holding the
 *                        RGB values of every sampled pixel in `0..255`.
 * @param count           Number of valid entries in the arrays.
 * @param numColors       Target palette size.
 * @returns final palette (averaged color per bucket).
 *
 * Exported for reuse by auto-colors analysis.
 */
export function medianCut(
  pixR: Float32Array,
  pixG: Float32Array,
  pixB: Float32Array,
  count: number,
  numColors: number
): RGB[] {
  if (count === 0) {
    return [{ r: 128, g: 128, b: 128 }];
  }

  // Index buffer: indices[k] is the index into pixR/pixG/pixB that the
  // k-th slot of the working array refers to. Sorted by axis in place.
  const indices = new Uint32Array(count);
  for (let i = 0; i < count; i++) indices[i] = i;

  // Bucket ranges into `indices`. Each bucket = indices[start..end).
  const bucketStart = new Int32Array(numColors);
  const bucketEnd = new Int32Array(numColors);
  bucketStart[0] = 0;
  bucketEnd[0] = count;
  let bucketCount = 1;

  // Reusable temp + histogram (allocated once, used for every split).
  const temp = new Uint32Array(count);
  const hist = new Uint32Array(256);

  while (bucketCount < numColors) {
    // Pick the bucket with the largest range on any axis
    let maxRange = -1;
    let maxBucket = -1;
    let maxAxis = 0;

    for (let i = 0; i < bucketCount; i++) {
      const s = bucketStart[i];
      const e = bucketEnd[i];
      const len = e - s;
      if (len < 2) continue;

      let rMin = Infinity, rMax = -Infinity;
      let gMin = Infinity, gMax = -Infinity;
      let bMin = Infinity, bMax = -Infinity;

      for (let k = s; k < e; k++) {
        const idx = indices[k];
        const r = pixR[idx], g = pixG[idx], b = pixB[idx];
        if (r < rMin) rMin = r;
        if (r > rMax) rMax = r;
        if (g < gMin) gMin = g;
        if (g > gMax) gMax = g;
        if (b < bMin) bMin = b;
        if (b > bMax) bMax = b;
      }

      const rangeR = rMax - rMin;
      const rangeG = gMax - gMin;
      const rangeB = bMax - bMin;

      const best = Math.max(rangeR, rangeG, rangeB);
      if (best > maxRange) {
        maxRange = best;
        maxBucket = i;
        maxAxis =
          rangeR >= rangeG && rangeR >= rangeB ? 0 :
          rangeG >= rangeB ? 1 : 2;
      }
    }

    if (maxBucket < 0) break; // no splittable bucket left

    // Sort that bucket by maxAxis using counting sort (256 bins, O(N+256))
    const sStart = bucketStart[maxBucket];
    const sEnd = bucketEnd[maxBucket];
    const sLen = sEnd - sStart;
    const axisArr = maxAxis === 0 ? pixR : maxAxis === 1 ? pixG : pixB;

    hist.fill(0);
    for (let k = sStart; k < sEnd; k++) {
      const v = axisArr[indices[k]];
      const bin = v < 0 ? 0 : v > 255 ? 255 : v | 0;
      hist[bin]++;
    }
    let cum = 0;
    for (let bin = 0; bin < 256; bin++) {
      const h = hist[bin];
      hist[bin] = cum;
      cum += h;
    }
    // Snapshot bucket to temp, then place via the histogram's running offset.
    for (let k = sStart; k < sEnd; k++) {
      temp[k - sStart] = indices[k];
    }
    for (let k = 0; k < sLen; k++) {
      const idx = temp[k];
      const v = axisArr[idx];
      const bin = v < 0 ? 0 : v > 255 ? 255 : v | 0;
      indices[sStart + hist[bin]++] = idx;
    }

    // Split at the midpoint
    const mid = Math.floor(sLen / 2);
    bucketEnd[maxBucket] = sStart + mid;
    bucketStart[bucketCount] = sStart + mid;
    bucketEnd[bucketCount] = sEnd;
    bucketCount++;
  }

  // Average each bucket into a final palette color
  const result: RGB[] = [];
  for (let i = 0; i < bucketCount; i++) {
    const s = bucketStart[i];
    const e = bucketEnd[i];
    const len = e - s;
    if (len === 0) {
      result.push({ r: 128, g: 128, b: 128 });
      continue;
    }
    let rSum = 0, gSum = 0, bSum = 0;
    for (let k = s; k < e; k++) {
      const idx = indices[k];
      rSum += pixR[idx];
      gSum += pixG[idx];
      bSum += pixB[idx];
    }
    result.push({
      r: Math.round(rSum / len),
      g: Math.round(gSum / len),
      b: Math.round(bSum / len),
    });
  }

  return result;
}

/**
 * Floyd-Steinberg dithering for better visual quality
 */
function ditherFloydSteinberg(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  palette: RGB[],
  labPalette: Array<{ l: number; a: number; b: number }>,
  indexed: Uint16Array,
  onRow?: (row: number) => void
): void {
  // Work in floating point for error diffusion
  const errR = new Float32Array(width * height);
  const errG = new Float32Array(width * height);
  const errB = new Float32Array(width * height);

  // Initialize with image data
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    errR[i] = data[o];
    errG[i] = data[o + 1];
    errB[i] = data[o + 2];
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;

      // Current pixel with accumulated error
      const cr = Math.max(0, Math.min(255, Math.round(errR[idx])));
      const cg = Math.max(0, Math.min(255, Math.round(errG[idx])));
      const cb = Math.max(0, Math.min(255, Math.round(errB[idx])));

      // Find nearest palette color
      const pl = rgbToLab({ r: cr, g: cg, b: cb });
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let j = 0; j < labPalette.length; j++) {
        const d = labDistance(pl, labPalette[j]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = j;
        }
      }

      indexed[idx] = bestIdx;
      const chosen = palette[bestIdx];

      // Error
      const diffR = errR[idx] - chosen.r;
      const diffG = errG[idx] - chosen.g;
      const diffB = errB[idx] - chosen.b;

      // Diffuse error (7/16 right, 3/16 below-left, 5/16 below, 1/16 below-right)
      const spread = (dx: number, dy: number, w: number) => {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          const ni = ny * width + nx;
          errR[ni] += diffR * (w / 16);
          errG[ni] += diffG * (w / 16);
          errB[ni] += diffB * (w / 16);
        }
      };

      spread(1, 0, 7);    // right
      spread(-1, 1, 3);   // below-left
      spread(0, 1, 5);    // below
      spread(1, 1, 1);    // below-right
    }
    onRow?.(y);
  }
}

/**
 * Refine palette with a few k-means iterations for better results.
 */
export function refinePalette(
  data: Uint8ClampedArray,
  palette: RGB[],
  indexed: Uint16Array,
  iterations: number = 3,
  onProgress?: ProgressFn
): { palette: RGB[]; indexed: Uint16Array } {
  const pixelCount = indexed.length;
  const numColors = palette.length;
  let currentPalette = [...palette];

  for (let iter = 0; iter < iterations; iter++) {
    onProgress?.(iter / iterations);

    // Accumulate color sums for each cluster
    const sums = Array.from({ length: numColors }, () => ({ r: 0, g: 0, b: 0, count: 0 }));

    for (let i = 0; i < pixelCount; i++) {
      const ci = indexed[i];
      const o = i * 4;
      sums[ci].r += data[o];
      sums[ci].g += data[o + 1];
      sums[ci].b += data[o + 2];
      sums[ci].count++;
    }

    // Update palette
    const newPalette: RGB[] = [];
    for (let j = 0; j < numColors; j++) {
      if (sums[j].count > 0) {
        newPalette.push({
          r: Math.round(sums[j].r / sums[j].count),
          g: Math.round(sums[j].g / sums[j].count),
          b: Math.round(sums[j].b / sums[j].count),
        });
      } else {
        newPalette.push(currentPalette[j]);
      }
    }
    currentPalette = newPalette;

    // Re-assign pixels
    const labPalette = currentPalette.map(rgbToLab);
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      const pl = rgbToLab({ r: data[o], g: data[o + 1], b: data[o + 2] });
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let j = 0; j < labPalette.length; j++) {
        const d = labDistance(pl, labPalette[j]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = j;
        }
      }
      indexed[i] = bestIdx;
    }
  }

  onProgress?.(1.0);
  return { palette: currentPalette, indexed };
}
