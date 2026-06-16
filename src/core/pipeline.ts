// ─── Processing Pipeline ────────────────────────────────────────────
import type {
  ProcessingConfig,
  ProcessedImage,
  ProcessingResult,
} from './types';
import { quantizeColors, refinePalette } from './quantizer';
import { slicSegment } from './superpixel';
import { mergeRegions, extractRegions } from './segmentation';
import { detectContours } from './contour';
import { runSaliencyDetection, createBoundaryMap } from './ai-segmentation';
import { assignColorIndices, buildPaletteColors, placeNumbers } from './numbering';

export type StepCallback = (step: string, progress: number) => void;

/**
 * Core pipeline logic shared between main-thread and Web Worker paths.
 *
 * @param data     - RGBA pixel data
 * @param width    - image width
 * @param height   - image height
 * @param config   - processing configuration
 * @param onStep   - optional progress callback
 * @param yieldFn  - optional async yield for main-thread responsiveness
 */
export async function runPipelineCore(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  config: ProcessingConfig,
  onStep?: StepCallback,
  yieldFn?: () => Promise<void>,
): Promise<ProcessingResult> {
  // Step 1: Color quantization
  onStep?.('quantizing', 0.1);
  const { palette, indexed } = quantizeColors(
    data, width, height, config.numColors, config.useDithering
  );

  // Step 1b: Refine with k-means
  onStep?.('quantizing', 0.2);
  const refined = refinePalette(data, palette, indexed, 3);

  await yieldFn?.();

  // Step 1.5: AI segmentation (optional)
  let boundaryMap: Uint8Array | undefined;
  if (config.useAiSegmentation) {
    onStep?.('ai-segmenting', 0.25);
    const saliencyMask = await runSaliencyDetection(data, width, height);
    boundaryMap = createBoundaryMap(saliencyMask, width, height);
    await yieldFn?.();
  }

  // Step 2: SLIC superpixel segmentation
  onStep?.('segmenting', 0.3);
  const labels = slicSegment(
    data, width, height,
    config.numSuperpixels,
    config.compactness,
    config.slicIterations
  );

  await yieldFn?.();

  // Step 3: Merge regions by color similarity (using original SLIC labels)
  onStep?.('merging', 0.5);
  mergeRegions(labels, data, width, height, config.mergeThreshold, config.minRegionArea, boundaryMap);

  // Step 4: Recolor merged regions by their dominant quantized color
  recolorLabels(labels, indexed, width, height);

  await yieldFn?.();

  // Step 5: Extract region metadata
  onStep?.('contours', 0.7);
  const regions = extractRegions(labels, data, width, height);

  // Step 6: Assign palette colors to regions
  assignColorIndices(regions, refined.palette);

  // Step 7: Detect contours
  const contours = detectContours(labels, width, height, regions);

  await yieldFn?.();

  // Step 8: Place numbers
  onStep?.('numbering', 0.85);
  placeNumbers(regions, labels, width, height);

  // Step 9: Build palette metadata
  const paletteColors = buildPaletteColors(regions, refined.palette);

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
