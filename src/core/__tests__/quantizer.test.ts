// ─── Quantizer Unit Tests ─────────────────────────────────────────
import { describe, it, expect } from 'vitest';
import { medianCut, quantizeColors, refinePalette } from '../quantizer';
import type { RGB } from '../types';

// ── Helpers ─────────────────────────────────────────────────────────

/** Create a tiny RGBA image with known flat-color blocks. */
function makeFlatImage(
  blocks: Array<{ color: RGB; pixels: number }>
): { data: Uint8ClampedArray; width: number; height: number } {
  const totalPixels = blocks.reduce((s, b) => s + b.pixels, 0);
  const data = new Uint8ClampedArray(totalPixels * 4);
  let offset = 0;
  for (const { color, pixels } of blocks) {
    for (let i = 0; i < pixels; i++) {
      data[offset] = color.r;
      data[offset + 1] = color.g;
      data[offset + 2] = color.b;
      data[offset + 3] = 255;
      offset += 4;
    }
  }
  // Make a roughly square image
  const width = Math.ceil(Math.sqrt(totalPixels));
  const height = Math.ceil(totalPixels / width);
  return { data, width, height };
}

/** Create a gradient RGBA image (horizontal red→blue). */
function makeGradientImage(w: number, h: number) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const t = x / (w - 1);
      data[o] = Math.round(255 * (1 - t));     // R: 255 → 0
      data[o + 1] = 0;                          // G: always 0
      data[o + 2] = Math.round(255 * t);        // B: 0 → 255
      data[o + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

/** Count unique values in a Uint16Array. */
function countUnique(arr: Uint16Array): Set<number> {
  const s = new Set<number>();
  for (let i = 0; i < arr.length; i++) s.add(arr[i]);
  return s;
}

// ── medianCut ───────────────────────────────────────────────────────

describe('medianCut', () => {
  it('returns a single default color for empty input', () => {
    const palette = medianCut(new Float32Array(0), new Float32Array(0), new Float32Array(0), 0, 4);
    expect(palette).toHaveLength(1);
    expect(palette[0]).toEqual({ r: 128, g: 128, b: 128 });
  });

  it('returns a single color when numColors=1', () => {
    const R = new Float32Array([100, 200]);
    const G = new Float32Array([150, 50]);
    const B = new Float32Array([0, 255]);
    const palette = medianCut(R, G, B, 2, 1);
    expect(palette).toHaveLength(1);
  });

  it('splits into correct number of buckets for 2 distinct colors', () => {
    // 10 red pixels + 10 blue pixels
    const n = 10;
    const R = new Float32Array([...Array(n).fill(255), ...Array(n).fill(0)]);
    const G = new Float32Array([...Array(n).fill(0), ...Array(n).fill(0)]);
    const B = new Float32Array([...Array(n).fill(0), ...Array(n).fill(255)]);
    const palette = medianCut(R, G, B, n * 2, 2);
    expect(palette).toHaveLength(2);

    // The two palette colors should be roughly red and blue
    const sorted = [...palette].sort((a, b) => a.r - b.r);
    expect(sorted[0].r).toBeLessThan(50);   // blue-ish
    expect(sorted[0].b).toBeGreaterThan(200);
    expect(sorted[1].r).toBeGreaterThan(200); // red-ish
    expect(sorted[1].b).toBeLessThan(50);
  });

  it('handles uniform single-color input without crashing', () => {
    const n = 100;
    const R = new Float32Array(n).fill(128);
    const G = new Float32Array(n).fill(128);
    const B = new Float32Array(n).fill(128);
    const palette = medianCut(R, G, B, n, 4);
    expect(palette.length).toBeGreaterThan(0);
    expect(palette.length).toBeLessThanOrEqual(4);
    // All colors should be close to (128,128,128)
    for (const c of palette) {
      expect(Math.abs(c.r - 128)).toBeLessThan(2);
      expect(Math.abs(c.g - 128)).toBeLessThan(2);
      expect(Math.abs(c.b - 128)).toBeLessThan(2);
    }
  });
});

// ── quantizeColors ──────────────────────────────────────────────────

describe('quantizeColors', () => {
  it('returns empty palette and zero-filled index for fully transparent image', () => {
    const data = new Uint8ClampedArray(4 * 4 * 4); // 4×4, all alpha=0
    const { palette, indexed } = quantizeColors(data, 4, 4, 4, false);
    // Palette is empty because no opaque pixels were sampled → assignment
    // pass is skipped → indexed stays zero-initialized (Uint16Array default).
    expect(palette).toHaveLength(0);
    expect(indexed).toHaveLength(16);
    expect(indexed.every(v => v === 0)).toBe(true);
  });

  it('returns palette with correct length for a 4-color image', () => {
    const blocks = [
      { color: { r: 255, g: 0, b: 0 }, pixels: 100 },     // red
      { color: { r: 0, g: 255, b: 0 }, pixels: 100 },     // green
      { color: { r: 0, g: 0, b: 255 }, pixels: 100 },     // blue
      { color: { r: 255, g: 255, b: 0 }, pixels: 100 },   // yellow
    ];
    const { data, width, height } = makeFlatImage(blocks);
    const { palette, indexed } = quantizeColors(data, width, height, 4, false);
    expect(palette).toHaveLength(4);
    expect(indexed).toHaveLength(width * height);
  });

  it('indexed array maps every pixel to a valid palette index', () => {
    const { data, width, height } = makeGradientImage(32, 32);
    const numColors = 8;
    const { palette, indexed } = quantizeColors(data, width, height, numColors, false);
    expect(palette).toHaveLength(numColors);
    for (let i = 0; i < indexed.length; i++) {
      expect(indexed[i]).toBeGreaterThanOrEqual(0);
      expect(indexed[i]).toBeLessThan(numColors);
    }
  });

  it('produces distinct palette entries for a gradient image', () => {
    const { data, width, height } = makeGradientImage(64, 64);
    const { palette } = quantizeColors(data, width, height, 8, false);
    // All palette entries should be somewhat different
    for (let i = 0; i < palette.length; i++) {
      for (let j = i + 1; j < palette.length; j++) {
        const dr = palette[i].r - palette[j].r;
        const dg = palette[i].g - palette[j].g;
        const db = palette[i].b - palette[j].b;
        const dist = Math.sqrt(dr * dr + dg * dg + db * db);
        // Should be at least somewhat different (not identical)
        expect(dist).toBeGreaterThan(0);
      }
    }
  });

  it('dithering mode produces valid indexed output', () => {
    const { data, width, height } = makeGradientImage(16, 16);
    const { palette, indexed } = quantizeColors(data, width, height, 4, true);
    expect(palette).toHaveLength(4);
    expect(indexed).toHaveLength(16 * 16);
    for (let i = 0; i < indexed.length; i++) {
      expect(indexed[i]).toBeGreaterThanOrEqual(0);
      expect(indexed[i]).toBeLessThan(4);
    }
  });

  it('accepts labBuf parameter without crashing (non-dithering path)', () => {
    const { data, width, height } = makeGradientImage(16, 16);
    const pixelCount = width * height;

    // Build a manual labBuf (just dummy values — won't match real LAB but tests the code path)
    const labBuf = new Float32Array(pixelCount * 3);
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      // Simple approximation: just normalize RGB to LAB-like range
      labBuf[i * 3] = data[o] * 100 / 255;
      labBuf[i * 3 + 1] = (data[o + 1] - 128);
      labBuf[i * 3 + 2] = (data[o + 2] - 128);
    }

    const { palette, indexed } = quantizeColors(data, width, height, 4, false, undefined, labBuf);
    expect(palette).toHaveLength(4);
    expect(indexed).toHaveLength(pixelCount);
    // Should produce valid indices
    for (let i = 0; i < indexed.length; i++) {
      expect(indexed[i]).toBeGreaterThanOrEqual(0);
      expect(indexed[i]).toBeLessThan(4);
    }
  });

  it('reports progress from 0 to 1', () => {
    const { data, width, height } = makeGradientImage(16, 16);
    const progressValues: number[] = [];
    quantizeColors(data, width, height, 4, false, (frac) => progressValues.push(frac));
    expect(progressValues.length).toBeGreaterThan(0);
    expect(progressValues[0]).toBe(0);
    expect(progressValues[progressValues.length - 1]).toBe(1);
  });
});

// ── refinePalette ───────────────────────────────────────────────────

describe('refinePalette', () => {
  it('returns same palette length after refinement', () => {
    const { data, width, height } = makeGradientImage(16, 16);
    const pixelCount = width * height;

    // Create initial palette and indexed
    const palette: RGB[] = [
      { r: 255, g: 0, b: 0 },
      { r: 0, g: 0, b: 255 },
    ];
    const indexed = new Uint16Array(pixelCount);
    // Simple split: left half = 0, right half = 1
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        indexed[y * width + x] = x < width / 2 ? 0 : 1;
      }
    }

    const { palette: refined, indexed: refinedIndexed } = refinePalette(data, palette, indexed, 2);
    expect(refined).toHaveLength(2);
    expect(refinedIndexed).toHaveLength(pixelCount);
  });

  it('refined palette moves toward actual data colors', () => {
    // Image: left half pure red, right half pure blue
    const w = 20, h = 20;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        if (x < w / 2) {
          data[o] = 255; data[o + 1] = 0; data[o + 2] = 0; data[o + 3] = 255;
        } else {
          data[o] = 0; data[o + 1] = 0; data[o + 2] = 255; data[o + 3] = 255;
        }
      }
    }

    // Bad initial palette: both colors are gray
    const palette: RGB[] = [
      { r: 100, g: 100, b: 100 },
      { r: 150, g: 150, b: 150 },
    ];
    const indexed = new Uint16Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const x = i % w;
      indexed[i] = x < w / 2 ? 0 : 1;
    }

    const { palette: refined } = refinePalette(data, palette, indexed, 3);

    // After refinement, palette[0] should be closer to red and palette[1] to blue
    expect(refined[0].r).toBeGreaterThan(refined[1].r);
    expect(refined[1].b).toBeGreaterThan(refined[0].b);
  });

  it('handles empty clusters (unused palette indices)', () => {
    const w = 10, h = 10;
    const data = new Uint8ClampedArray(w * h * 4).fill(0);
    // Make all pixels red
    for (let i = 0; i < w * h; i++) {
      data[i * 4] = 255; data[i * 4 + 3] = 255;
    }

    const palette: RGB[] = [
      { r: 255, g: 0, b: 0 },
      { r: 0, g: 255, b: 0 },
      { r: 0, g: 0, b: 255 },
    ];
    // All pixels assigned to color 0
    const indexed = new Uint16Array(w * h);

    const { palette: refined } = refinePalette(data, palette, indexed, 2);
    expect(refined).toHaveLength(3);
    // First color should converge to red
    expect(refined[0].r).toBeGreaterThan(200);
    // Unused colors should keep their original values
    expect(refined[1]).toEqual({ r: 0, g: 255, b: 0 });
    expect(refined[2]).toEqual({ r: 0, g: 0, b: 255 });
  });
});
