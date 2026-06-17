// ─── Processing Pipeline ────────────────────────────────────────────
import type {
  ProcessingConfig,
  ProcessedImage,
  ProcessingResult,
  ProgressFn,
} from './types';
import { TARGET_PX_PER_SUPERPIXEL } from './types';
import { quantizeColors } from './quantizer';
import { slicSegment } from './superpixel';
import { rgbToLab } from './color-utils';
import { mergeRegions, extractRegions } from './segmentation';
import { detectContours } from './contour';
import { runSaliencyDetection, createBoundaryMap } from './ai-segmentation';
import { assignColorIndices, buildPaletteColors, placeNumbers } from './numbering';

export type StepCallback = (step: string, progress: number) => void;

/**
 * Wraps an inline stage progress fraction into the overall pipeline progress.
 *
 *   stageStart —— 0.0 —— frac —— 1.0 —— stageEnd
 *
 * Returns a `ProgressFn` that pushes current overall progress to the
 * `StepCallback` for the given step label.
 */
function makeSubProgress(
  step: string,
  stageStart: number,
  stageEnd: number,
  onStep?: StepCallback
): ProgressFn {
  return (frac: number) => {
    const clamped = Math.max(0, Math.min(1, frac));
    const overall = stageStart + clamped * (stageEnd - stageStart);
    onStep?.(step, overall);
  };
}

/**
 * Core pipeline logic shared between main-thread and Web Worker paths.
 *
 * When config.numSuperpixels === 0, auto-computes the count from image size
 * (target ~400 px/superpixel). Similarly, config.numColors === 0 falls back
 * to 24. SLIC iterations cap at 5 on large superpixel sets (>2000) since
 * convergence is faster with more centres.
 *
 * Reports intra-stage progress for long passes (quantization indexing,
 * SLIC iterations, contour/number loops).
 *
 * Overall progress budget:
 *   quantizing    0.05 – 0.30   (k-means++ init + 3 Lloyd iterations + mapping)
 *   ai-segmenting 0.30 – 0.42   (only when enabled)
 *   segmenting    0.42 – 0.62   (SLIC)
 *   merging       0.62 – 0.80   (region merging + recolor)
 *   contours      0.80 – 0.94   (extract + assign color + detect contours)
 *   numbering     0.94 – 0.99   (place numbers + build palette metadata)
 *   done          1.00
 */
export async function runPipelineCore(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  config: ProcessingConfig,
  onStep?: StepCallback,
  yieldFn?: () => Promise<void>,
): Promise<ProcessingResult> {
  const pixelCount = width * height;

  // Adaptive defaults: when the config leaves numSuperpixels at 0, compute
  // a reasonable count from the image size so detail quality is consistent
  // regardless of resolution.
  const effectiveSuperpixels =
    config.numSuperpixels > 0
      ? config.numSuperpixels
      : Math.max(400, Math.ceil(pixelCount / TARGET_PX_PER_SUPERPIXEL));

  // numColors === 0 → fallback to 24 (auto-colors normally sets this earlier)
  const effectiveColors = config.numColors > 0 ? config.numColors : 24;

  // Fewer SLIC iterations when we have many superpixels — they converge
  // faster because centres are already well-placed densely.
  const effectiveIterations =
    effectiveSuperpixels > 2000 ? Math.min(config.slicIterations, 5) : config.slicIterations;

  // Build a shared CIELAB buffer once — saves ~4 redundant rgbToLab scans across
  // quantizeColors (Lloyd + final assignment) and slicSegment (SLIC + refine iteration).
  // Dithering still uses per-pixel rgbToLab since error diffusion modifies pixel values.
  onStep?.('lab-build', 0.0);
  const labBuf = new Float32Array(pixelCount * 3);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    const lab = rgbToLab({ r: data[o], g: data[o + 1], b: data[o + 2] });
    labBuf[i * 3]     = lab.l;
    labBuf[i * 3 + 1] = lab.a;
    labBuf[i * 3 + 2] = lab.b;
  }
  onStep?.('lab-build', 0.05);

  // Step 1: Color quantization — k-means++ init + Lloyd + mapping (25%)
  const qProgress = makeSubProgress('quantizing', 0.05, 0.30, onStep);
  const { palette, indexed } = quantizeColors(
    data, width, height, effectiveColors, config.useDithering, qProgress, labBuf
  );

  await yieldFn?.();

  // Step 1.5: AI segmentation (optional)
  let boundaryMap: Uint8Array | undefined;
  if (config.useAiSegmentation) {
    onStep?.('ai-segmenting', 0.30);
    const saliencyMask = await runSaliencyDetection(data, width, height);
    boundaryMap = createBoundaryMap(saliencyMask, width, height);
    onStep?.('ai-segmenting', 0.42);
    await yieldFn?.();
  }

  // Step 2: SLIC superpixel segmentation (20%)
  const slicProgress = makeSubProgress('segmenting', 0.42, 0.62, onStep);
  const labels = slicSegment(
    data, width, height,
    effectiveSuperpixels,
    config.compactness,
    effectiveIterations,
    slicProgress,
    labBuf
  );
  onStep?.('segmenting', 0.62);

  await yieldFn?.();

  // Step 3: Merge regions by color similarity (18%)
  const mergeProgress = makeSubProgress('merging', 0.62, 0.80, onStep);
  mergeRegions(
    labels, data, width, height,
    config.mergeThreshold, config.minRegionArea,
    boundaryMap, mergeProgress
  );

  // Step 4: Recolor merged regions by their dominant quantized color
  recolorLabels(labels, indexed, width, height);

  await yieldFn?.();

  // Step 5: Extract region metadata
  onStep?.('contours', 0.80);
  const regions = extractRegions(labels, data, width, height);

  // Step 6: Assign palette colors to regions
  assignColorIndices(regions, palette);

  // Step 7: Detect contours (10%)
  const contourProgress = makeSubProgress('contours', 0.84, 0.94, onStep);
  const contours = detectContours(labels, width, height, regions, contourProgress);

  await yieldFn?.();

  // Step 8: Place numbers (5%)
  const numProgress = makeSubProgress('numbering', 0.94, 0.99, onStep);
  placeNumbers(regions, labels, width, height, numProgress);

  // Step 9: Build palette metadata
  const paletteColors = buildPaletteColors(regions, palette);

  onStep?.('done', 1.0);

  return {
    labelMap: labels,
    regions,
    palette: paletteColors,
    contours,
    width,
    height,
    config,
    aiBoundaryMap: boundaryMap,
  };
}

/**
 * Run the full pipeline on the main thread (with yields for UI responsiveness).
 */
export async function processImage(
  image: ProcessedImage,
  config: ProcessingConfig,
  onStep?: StepCallback
): Promise<ProcessingResult> {
  const { working } = image;
  return runPipelineCore(working.data, working.width, working.height, config, onStep, yieldToMain);
}

/**
 * Reassign each superpixel's label to the most common quantized color index
 * among its pixels. This way the label map reflects merged color regions.
 */
function recolorLabels(
  labels: Int32Array,
  indexed: Uint16Array,
  width: number,
  height: number
): void {
  const pixelCount = width * height;

  // Find max label
  let maxLabel = 0;
  for (let i = 0; i < pixelCount; i++) {
    if (labels[i] > maxLabel) maxLabel = labels[i];
  }

  // For each label, count how many pixels map to each color index
  const colorCounts = new Map<number, Map<number, number>>();
  for (let l = 0; l <= maxLabel; l++) {
    colorCounts.set(l, new Map());
  }

  for (let i = 0; i < pixelCount; i++) {
    const label = labels[i];
    const colorIdx = indexed[i];
    const counts = colorCounts.get(label)!;
    counts.set(colorIdx, (counts.get(colorIdx) ?? 0) + 1);
  }

  // Map each label to its most common color index
  const labelToColor = new Int32Array(maxLabel + 1);
  for (let l = 0; l <= maxLabel; l++) {
    const counts = colorCounts.get(l)!;
    let bestColor = 0;
    let bestCount = 0;
    for (const [color, count] of counts) {
      if (count > bestCount) {
        bestCount = count;
        bestColor = color;
      }
    }
    labelToColor[l] = bestColor;
  }

  // Replace labels with color indices
  for (let i = 0; i < pixelCount; i++) {
    labels[i] = labelToColor[labels[i]];
  }
}

/**
 * Yield to the main thread to keep the UI responsive.
 */
function yieldToMain(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}
