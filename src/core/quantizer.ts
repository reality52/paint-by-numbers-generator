// ─── Median-Cut Color Quantizer ─────────────────────────────────────
import type { RGB } from './types';
import { rgbToLab, labDistance, getRgb, setRgb } from './color-utils';

interface ColorBucket {
  pixels: RGB[];
  /** Precomputed LAB for first N representative pixels */
  labCache?: Map<string, { l: number; a: number; b: number }>;
}

/**
 * Median-cut quantization: reduce an image to `numColors` colors.
 * Works in LAB space for perceptually uniform results.
 */
export function quantizeColors(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  numColors: number,
  useDithering: boolean
): { palette: RGB[]; indexed: Uint16Array } {
  const pixelCount = width * height;

  // Sample pixels (skip fully transparent)
  const pixels: RGB[] = [];
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    if (data[o + 3] > 128) {
      pixels.push({ r: data[o], g: data[o + 1], b: data[o + 2] });
    }
  }

  if (pixels.length === 0) {
    return { palette: [], indexed: new Uint16Array(pixelCount) };
  }

  // Median cut
  const palette = medianCut(pixels, numColors);

  // Map each pixel to nearest palette color
  const indexed = new Uint16Array(pixelCount);
  const labPalette = palette.map(rgbToLab);

  if (useDithering) {
    ditherFloydSteinberg(data, width, height, palette, labPalette, indexed);
  } else {
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      const pr = data[o], pg = data[o + 1], pb = data[o + 2];
      let bestIdx = 0;
      let bestDist = Infinity;
      const pl = rgbToLab({ r: pr, g: pg, b: pb });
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

  return { palette, indexed };
}

/**
 * Median-cut algorithm: recursively split color space.
 * Exported for reuse by auto-colors analysis.
 */
export function medianCut(pixels: RGB[], numColors: number): RGB[] {
  if (pixels.length === 0) return [{ r: 128, g: 128, b: 128 }];

  const initialBucket: ColorBucket = { pixels };
  const buckets: ColorBucket[] = [initialBucket];

  while (buckets.length < numColors) {
    // Find bucket with largest color range
    let maxRange = -1;
    let maxIdx = 0;

    for (let i = 0; i < buckets.length; i++) {
      const b = buckets[i];
      if (b.pixels.length < 2) continue;

      let rMin = 255, rMax = 0;
      let gMin = 255, gMax = 0;
      let bMin = 255, bMax = 0;

      for (const p of b.pixels) {
        if (p.r < rMin) rMin = p.r;
        if (p.r > rMax) rMax = p.r;
        if (p.g < gMin) gMin = p.g;
        if (p.g > gMax) gMax = p.g;
        if (p.b < bMin) bMin = p.b;
        if (p.b > bMax) bMax = p.b;
      }

      const rangeR = rMax - rMin;
      const rangeG = gMax - gMin;
      const rangeB = bMax - bMin;
      const range = Math.max(rangeR, rangeG, rangeB);

      if (range > maxRange) {
        maxRange = range;
        maxIdx = i;
      }
    }

    if (maxRange <= 0) break;

    const bucket = buckets[maxIdx];
    const ps = bucket.pixels;

    // Find the axis with the largest range
    let rMin = 255, rMax = 0, gMin = 255, gMax = 0, bMin = 255, bMax = 0;
    for (const p of ps) {
      rMin = Math.min(rMin, p.r); rMax = Math.max(rMax, p.r);
      gMin = Math.min(gMin, p.g); gMax = Math.max(gMax, p.g);
      bMin = Math.min(bMin, p.b); bMax = Math.max(bMax, p.b);
    }

    const rangeR = rMax - rMin;
    const rangeG = gMax - gMin;
    const rangeB = bMax - bMin;

    let sortFn: (a: RGB, b: RGB) => number;
    if (rangeR >= rangeG && rangeR >= rangeB) {
      sortFn = (a, b) => a.r - b.r;
    } else if (rangeG >= rangeR && rangeG >= rangeB) {
      sortFn = (a, b) => a.g - b.g;
    } else {
      sortFn = (a, b) => a.b - b.b;
    }

    ps.sort(sortFn);
    const mid = Math.floor(ps.length / 2);

    buckets.splice(maxIdx, 1, { pixels: ps.slice(0, mid) }, { pixels: ps.slice(mid) });
  }

  // Average color of each bucket
  return buckets.map(b => {
    const ps = b.pixels;
    if (ps.length === 0) return { r: 128, g: 128, b: 128 };
    let rSum = 0, gSum = 0, bSum = 0;
    for (const p of ps) {
      rSum += p.r;
      gSum += p.g;
      bSum += p.b;
    }
    return {
      r: Math.round(rSum / ps.length),
      g: Math.round(gSum / ps.length),
      b: Math.round(bSum / ps.length),
    };
  });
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
  indexed: Uint16Array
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
  }
}

/**
 * Refine palette with a few k-means iterations for better results.
 */
export function refinePalette(
  data: Uint8ClampedArray,
  palette: RGB[],
  indexed: Uint16Array,
  iterations: number = 3
): { palette: RGB[]; indexed: Uint16Array } {
  const pixelCount = indexed.length;
  const numColors = palette.length;
  let currentPalette = [...palette];

  for (let iter = 0; iter < iterations; iter++) {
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

  return { palette: currentPalette, indexed };
}
