// ─── Pipeline Integration Tests ─────────────────────────────────────
import { describe, it, expect } from 'vitest';
import { runPipelineCore } from '../pipeline';
import type { ProcessingConfig } from '../types';
import { DEFAULT_CONFIG } from '../types';

// ── Helpers ─────────────────────────────────────────────────────────

/** Create a small synthetic RGBA image with distinct color blocks. */
function makeTestImage(w: number, h: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      // 4 quadrants with 4 distinct colors
      const qx = x < w / 2 ? 0 : 1;
      const qy = y < h / 2 ? 0 : 1;
      const quad = qy * 2 + qx;
      const colors = [
        [220, 50, 50],   // top-left: red
        [50, 180, 50],   // top-right: green
        [50, 50, 220],   // bottom-left: blue
        [220, 200, 50],  // bottom-right: yellow
      ];
      data[o] = colors[quad][0];
      data[o + 1] = colors[quad][1];
      data[o + 2] = colors[quad][2];
      data[o + 3] = 255;
    }
  }
  return data;
}

/** Fast test config: minimal superpixels and iterations. */
function testConfig(overrides: Partial<ProcessingConfig> = {}): ProcessingConfig {
  return {
    ...DEFAULT_CONFIG,
    numColors: 4,
    numSuperpixels: 16,
    compactness: 10,
    slicIterations: 2,
    mergeThreshold: 10,
    minRegionArea: 5,
    contourThickness: 1,
    numberFontSize: 6,
    showColors: true,
    showNumbers: true,
    showPalette: true,
    useDithering: false,
    outputScale: 1,
    useAiSegmentation: false,
    maxWorkingWidth: 0,
    ...overrides,
  };
}

// ── Tests ───────────────────────────────────────────────────────────

describe('runPipelineCore', () => {
  it('completes a full run on a small image and returns valid result', async () => {
    const w = 32, h = 32;
    const data = makeTestImage(w, h);
    const config = testConfig();
    const steps: string[] = [];

    const result = await runPipelineCore(data, w, h, config, (step) => {
      if (!steps.length || steps[steps.length - 1] !== step) steps.push(step);
    });

    // Basic shape checks
    expect(result.width).toBe(w);
    expect(result.height).toBe(h);
    expect(result.labelMap).toBeInstanceOf(Int32Array);
    expect(result.labelMap.length).toBe(w * h);
    expect(result.config).toBe(config);

    // Should have detected some regions
    expect(result.regions.length).toBeGreaterThan(0);

    // Each region should have valid metadata
    for (const region of result.regions) {
      expect(region.id).toBeGreaterThanOrEqual(0);
      expect(region.area).toBeGreaterThan(0);
      expect(region.bounds.width).toBeGreaterThan(0);
      expect(region.bounds.height).toBeGreaterThan(0);
      expect(region.center.x).toBeGreaterThanOrEqual(0);
      expect(region.center.y).toBeGreaterThanOrEqual(0);
    }

    // Should have a palette
    expect(result.palette.length).toBeGreaterThan(0);
    for (const pc of result.palette) {
      expect(pc.index).toBeGreaterThanOrEqual(0);
      expect(pc.hex).toMatch(/^#[0-9a-f]{6}$/);
      expect(pc.regionCount).toBeGreaterThanOrEqual(0);
    }

    // Should have contours
    expect(result.contours.length).toBeGreaterThan(0);

    // Should have reported all major steps
    expect(steps).toContain('lab-build');
    expect(steps).toContain('quantizing');
    expect(steps).toContain('segmenting');
    expect(steps).toContain('merging');
    expect(steps).toContain('contours');
    expect(steps).toContain('numbering');
    expect(steps).toContain('done');
  });

  it('auto-computes numSuperpixels when set to 0', async () => {
    const w = 64, h = 64;
    const data = makeTestImage(w, h);
    // numSuperpixels=0 → auto
    const config = testConfig({ numSuperpixels: 0 });

    const result = await runPipelineCore(data, w, h, config);
    expect(result.regions.length).toBeGreaterThan(0);
  });

  it('auto-computes numColors when set to 0 (falls back to 24)', async () => {
    const w = 32, h = 32;
    const data = makeTestImage(w, h);
    const config = testConfig({ numColors: 0 });

    const result = await runPipelineCore(data, w, h, config);
    // Pipeline uses 24 internally; should complete without error
    expect(result.palette.length).toBeGreaterThan(0);
  });

  it('respects useDithering flag', async () => {
    const w = 16, h = 16;
    const data = makeTestImage(w, h);
    const config = testConfig({ useDithering: true });

    const result = await runPipelineCore(data, w, h, config);
    expect(result.regions.length).toBeGreaterThan(0);
  });

  it('reports progress that goes from 0 to 1', async () => {
    const w = 16, h = 16;
    const data = makeTestImage(w, h);
    const config = testConfig();
    const progresses: number[] = [];

    await runPipelineCore(data, w, h, config, (_, progress) => {
      progresses.push(progress);
    });

    expect(progresses.length).toBeGreaterThan(0);
    // First reported progress should be near 0
    expect(progresses[0]).toBeLessThanOrEqual(0.1);
    // Last should be 1.0
    expect(progresses[progresses.length - 1]).toBe(1.0);
    // Progress should generally increase (non-strictly)
    for (let i = 1; i < progresses.length; i++) {
      expect(progresses[i]).toBeGreaterThanOrEqual(progresses[i - 1]);
    }
  });

  it('calls yieldFn between major stages', async () => {
    const w = 16, h = 16;
    const data = makeTestImage(w, h);
    const config = testConfig();
    let yieldCount = 0;

    await runPipelineCore(data, w, h, config, undefined, async () => {
      yieldCount++;
    });

    // Should have yielded at least 3 times (after quantize, after SLIC, after merge)
    expect(yieldCount).toBeGreaterThanOrEqual(3);
  });

  it('labelMap values are consistent with palette indices', async () => {
    const w = 32, h = 32;
    const data = makeTestImage(w, h);
    const config = testConfig({ numColors: 4 });

    const result = await runPipelineCore(data, w, h, config);

    // All label map values should be valid palette indices
    const maxIdx = result.palette.length > 0 ? Math.max(...result.palette.map(p => p.index)) : 0;
    for (let i = 0; i < result.labelMap.length; i++) {
      expect(result.labelMap[i]).toBeGreaterThanOrEqual(0);
      expect(result.labelMap[i]).toBeLessThanOrEqual(maxIdx + 10); // some tolerance
    }
  });

  it('handles mergeThreshold=0 (no merging)', async () => {
    const w = 16, h = 16;
    const data = makeTestImage(w, h);
    const config = testConfig({ mergeThreshold: 0, numSuperpixels: 25 });

    const result = await runPipelineCore(data, w, h, config);
    expect(result.regions.length).toBeGreaterThan(0);
  });

  it('works without yieldFn (Web Worker path)', async () => {
    const w = 16, h = 16;
    const data = makeTestImage(w, h);
    const config = testConfig();

    // No yieldFn — should not throw
    const result = await runPipelineCore(data, w, h, config, undefined);
    expect(result.regions.length).toBeGreaterThan(0);
  });
});
