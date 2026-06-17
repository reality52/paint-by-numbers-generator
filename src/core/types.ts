// ─── Core Type Definitions ──────────────────────────────────────────

export interface RGB {
  r: number;
  g: number;
  b: number;
}

export interface LAB {
  l: number;
  a: number;
  b: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect extends Point, Size {}

export interface ProcessingConfig {
  /** Number of colors in the final palette (2–64) */
  numColors: number;
  /** Number of SLIC superpixels before merging (more = finer detail) */
  numSuperpixels: number;
  /** SLIC compactness: higher = more regular grid, lower = follows edges */
  compactness: number;
  /** SLIC iterations */
  slicIterations: number;
  /** Merge threshold: LAB color distance below which regions are merged (0 = no merge) */
  mergeThreshold: number;
  /** Minimum region area in pixels (regions smaller than this get merged) */
  minRegionArea: number;
  /** Contour line thickness in pixels */
  contourThickness: number;
  /** Font size for numbers inside regions */
  numberFontSize: number;
  /** Show color fill in regions (vs. outline-only) */
  showColors: boolean;
  /** Show numbers inside regions */
  showNumbers: boolean;
  /** Show palette legend */
  showPalette: boolean;
  /** Enable Floyd-Steinberg dithering during quantization */
  useDithering: boolean;
  /** Output resolution multiplier (1x = same as preview, 2x = double for print) */
  outputScale: number;
  /** Use AI (U2-Net) object detection to prevent merging across object boundaries */
  useAiSegmentation: boolean;
  /** Max working buffer width in pixels (0 = no downscale, use original). Images wider than this are uniformly downscaled before the pipeline for speed/memory. Export always uses the original full-resolution image. */
  maxWorkingWidth: number;
}

export interface DiamondMosaicConfig {
  /** Diamond size in pixels */
  diamondSize: number;
  /** Number of colors */
  numColors: number;
  /** Show drill numbers */
  showNumbers: boolean;
  /** Diamond shape: round or square */
  shape: 'round' | 'square';
  /** Gap between diamonds */
  gap: number;
  /** Canvas background (typically white) */
  backgroundColor: string;
}

export interface ImageData {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface ProcessedImage {
  /** Original image data (full resolution) */
  original: ImageData;
  /**
   * Working-size image. The full pipeline now runs at original resolution,
   * so `working` and `original` reference the same canvas. Kept for
   * backwards compatibility with downstream consumers.
   */
  working: ImageData;
  /** Scale factor from original to working (always 1 now) */
  scale: number;
}

export interface Region {
  id: number;
  /** Palette color index */
  colorIndex: number;
  /** Average RGB of the region */
  avgColor: RGB;
  /** Pixel count */
  area: number;
  /** Bounding box */
  bounds: Rect;
  /** Center point (for number placement) */
  center: Point;
  /** Contour points forming the region boundary */
  contour: Point[];
}

export interface PaletteColor {
  index: number;
  color: RGB;
  hex: string;
  /** How many regions use this color */
  regionCount: number;
  /** Total pixel area */
  totalArea: number;
}

export interface ContourPath {
  points: Point[];
  regionId: number;
}

export interface ProcessingResult {
  /** Final region map (each pixel → region id) */
  labelMap: Int32Array;
  /** All detected regions */
  regions: Region[];
  /** Color palette */
  palette: PaletteColor[];
  /** Contour paths for rendering */
  contours: ContourPath[];
  /** Image dimensions */
  width: number;
  height: number;
  /** Processing config used */
  config: ProcessingConfig;
  /** AI-detected object boundaries (optional, from U2-Net saliency) */
  aiBoundaryMap?: Uint8Array;
}

export interface ExportOptions {
  format: 'png' | 'pdf' | 'print';
  scale: number;
  showColors: boolean;
  showNumbers: boolean;
  showPalette: boolean;
  paperSize?: 'a4' | 'a3' | 'letter' | 'custom';
  orientation?: 'portrait' | 'landscape';
}

export type AppMode = 'paint-by-numbers' | 'diamond-mosaic';

export type ProcessingStep =
  | 'idle'
  | 'loading'
  | 'quantizing'
  | 'ai-segmenting'
  | 'segmenting'
  | 'merging'
  | 'contours'
  | 'numbering'
  | 'rendering'
  | 'done'
  | 'error';

export interface AppState {
  mode: AppMode;
  config: ProcessingConfig;
  diamondConfig: DiamondMosaicConfig;
  imageFile: File | null;
  processedImage: ProcessedImage | null;
  result: ProcessingResult | null;
  currentStep: ProcessingStep;
  progress: number;
  error: string | null;
  selectedRegionId: number | null;
  /** Undo stack (label maps) */
  history: Int32Array[];
  historyIndex: number;
}

// ─── Default Configurations ─────────────────────────────────────────

/**
 * Default max working width from `ProcessingConfig.maxWorkingWidth`.
 * Used as a reference default both here and as the fallback in loadImage().
 * 0 = no downscale (process at original resolution).
 */
export const DEFAULT_MAX_WORKING_WIDTH = 2000;

export const DEFAULT_CONFIG: ProcessingConfig = {
  numColors: 24,
  /** 0 = auto-compute based on image size (target ~400 px per superpixel) */
  numSuperpixels: 0,
  compactness: 0,
  slicIterations: 5,
  mergeThreshold: 0,
  minRegionArea: 50,
  contourThickness: 0.5,
  numberFontSize: 6,
  showColors: true,
  showNumbers: true,
  showPalette: true,
  useDithering: true,
  outputScale: 1,
  useAiSegmentation: false,
  maxWorkingWidth: DEFAULT_MAX_WORKING_WIDTH,
};

export const DEFAULT_DIAMOND_CONFIG: DiamondMosaicConfig = {
  diamondSize: 10,
  numColors: 30,
  showNumbers: true,
  shape: 'round',
  gap: 1,
  backgroundColor: '#ffffff',
};

/**
 * Target pixels per superpixel for adaptive numSuperpixels calculation.
 * When `numSuperpixels === 0` in the config, the pipeline computes
 * `pixelCount / TARGET_PX_PER_SUPERPIXEL` to preserve consistent detail
 * across different image sizes. ~400 px/sp gives roughly 20×20 pixel
 * superpixels — fine enough for paint-by-numbers without being too slow.
 */
export const TARGET_PX_PER_SUPERPIXEL = 400;

/**
 * Progress callback for inline progress reporting inside pipeline stages.
 * `frac` is in [0, 1] representing how far through the stage we are.
 */
export type ProgressFn = (frac: number) => void;

/** LAB color space constants */
export const LAB_EPSILON = 0.008856;
export const LAB_KAPPA = 903.3;
