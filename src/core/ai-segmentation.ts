// ─── AI Segmentation (U2-Net via ONNX Runtime) ─────────────────────
//
// The onnxruntime-web runtime (~13 MB WASM + ~.mjs wrapper) is loaded LAZILY:
// it is only fetched the first time the user actually runs the pipeline with
// `useAiSegmentation: true`. Default users (AI off) pay zero cost on initial
// load. The type-only import is erased at build time, so no ONNX code lands
// in the worker bundle — Rollup/Vite splits the dynamic import into its own
// chunk that the browser fetches only when `loadModel()` is called.
import type * as ort from 'onnxruntime-web/wasm';

const MODEL_URL = '/models/u2netp.onnx';
const INPUT_SIZE = 320;

// Mean/std for U2-Net normalization
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

// Module handle for the dynamically-loaded ONNX runtime. `null` until
// `loadModel()` is called for the first time; from then on it's stable.
let ortRuntime: typeof ort | null = null;
let session: ort.InferenceSession | null = null;

/**
 * Load the U2-Net model on first use and return the cached InferenceSession.
 *
 * Triggers a dynamic `import('onnxruntime-web/wasm')` so the runtime chunk
 * (~.mjs wrapper, which itself fetches the WASM blob from /ort-wasm-*.wasm
 * via the ortWasmPlugin) only loads when AI segmentation is actually used.
 */
async function loadModel(): Promise<ort.InferenceSession> {
  if (session) return session;

  const ort = await import('onnxruntime-web/wasm');
  ortRuntime = ort;

  // Disable multi-threading (avoids SharedArrayBuffer + COOP/COEP requirements)
  ort.env.wasm.numThreads = 1;

  session = await ort.InferenceSession.create(MODEL_URL, {
    executionProviders: ['wasm'],
  });
  return session;
}

/**
 * Run U2-Net inference on an image and return a saliency mask.
 *
 * @param data   - RGBA pixel data (Uint8ClampedArray)
 * @param width  - image width
 * @param height - image height
 * @returns Float32Array of size width*height with values in [0,1]
 *          (1 = salient object, 0 = background)
 */
export async function runSaliencyDetection(
  data: Uint8ClampedArray,
  width: number,
  height: number
): Promise<Float32Array> {
  const model = await loadModel();

  // 1. Preprocess: resize to 320x320, normalize to NCHW
  const inputData = preprocessImage(data, width, height);

  // 2. Create input tensor (ortRuntime is guaranteed non-null after loadModel)
  const inputName = model.inputNames[0];
  const inputTensor = new ortRuntime!.Tensor('float32', inputData, [1, 3, INPUT_SIZE, INPUT_SIZE]);

  // 3. Run inference
  const results = await model.run({ [inputName]: inputTensor });
  const outputName = model.outputNames[0];
  const outputTensor = results[outputName];
  const rawMask = outputTensor.data as Float32Array; // shape [1, 1, 320, 320]

  // 4. Postprocess: resize mask back to original dimensions, sigmoid
  const mask = postprocessMask(rawMask, INPUT_SIZE, INPUT_SIZE, width, height);

  return mask;
}

/**
 * Convert RGBA pixel data to NCHW float tensor normalized with ImageNet mean/std.
 * Resizes to INPUT_SIZE x INPUT_SIZE using simple nearest-neighbor sampling.
 */
function preprocessImage(
  data: Uint8ClampedArray,
  srcW: number,
  srcH: number
): Float32Array {
  const size = INPUT_SIZE;
  const tensor = new Float32Array(1 * 3 * size * size);

  const scaleX = srcW / size;
  const scaleY = srcH / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const srcX = Math.min(Math.floor(x * scaleX), srcW - 1);
      const srcY = Math.min(Math.floor(y * scaleY), srcH - 1);
      const srcIdx = (srcY * srcW + srcX) * 4;

      const r = data[srcIdx] / 255;
      const g = data[srcIdx + 1] / 255;
      const b = data[srcIdx + 2] / 255;

      const dstIdx = y * size + x;
      // NCHW: channel 0 (R), channel 1 (G), channel 2 (B)
      tensor[0 * size * size + dstIdx] = (r - MEAN[0]) / STD[0];
      tensor[1 * size * size + dstIdx] = (g - MEAN[1]) / STD[1];
      tensor[2 * size * size + dstIdx] = (b - MEAN[2]) / STD[2];
    }
  }

  return tensor;
}

/**
 * Resize the model output mask back to the original image size.
 * Auto-detects whether the model already applied sigmoid (outputs in [0,1])
 * or still outputs raw logits (e.g. [-10, +10]). If logits are detected,
 * sigmoid is applied. If probabilities are detected, values are clamped to [0,1].
 */
function postprocessMask(
  rawMask: Float32Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Float32Array {
  // Auto-detect: check raw output range
  let rawMin = Infinity, rawMax = -Infinity;
  for (let i = 0; i < rawMask.length; i++) {
    if (rawMask[i] < rawMin) rawMin = rawMask[i];
    if (rawMask[i] > rawMax) rawMax = rawMask[i];
  }
  // If all values are in [0,1] range, the model already applied sigmoid.
  // If values exceed that range, they are raw logits — apply sigmoid.
  const needsSigmoid = rawMin < -0.5 || rawMax > 1.5;

  const mask = new Float32Array(dstW * dstH);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;

  for (let y = 0; y < dstH; y++) {
    for (let x = 0; x < dstW; x++) {
      const srcX = Math.min(Math.floor(x * scaleX), srcW - 1);
      const srcY = Math.min(Math.floor(y * scaleY), srcH - 1);
      let val = rawMask[srcY * srcW + srcX];
      if (needsSigmoid) {
        val = 1 / (1 + Math.exp(-val));
      }
      mask[y * dstW + x] = Math.max(0, Math.min(1, val));
    }
  }

  return mask;
}

/**
 * Create a boundary map from a saliency mask.
 * Pixels where the mask changes sharply (object edges) are marked as boundaries.
 * Returns a Uint8Array where 1 = boundary pixel (should not be merged across).
 */
export function createBoundaryMap(
  mask: Float32Array,
  width: number,
  height: number,
  edgeThreshold: number = 0.1
): Uint8Array {
  const boundaries = new Uint8Array(width * height);

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const v = mask[idx];

      // Check 4-connected neighbors for mask discontinuity
      const dRight = Math.abs(v - mask[idx + 1]);
      const dDown = Math.abs(v - mask[idx + width]);
      const dLeft = Math.abs(v - mask[idx - 1]);
      const dUp = Math.abs(v - mask[idx - width]);

      const maxDiff = Math.max(dRight, dDown, dLeft, dUp);
      if (maxDiff > edgeThreshold) {
        boundaries[idx] = 1;
      }
    }
  }

  return boundaries;
}

/**
 * Dispose the model session to free memory.
 */
export function disposeModel(): void {
  if (session) {
    session.release();
    session = null;
  }
}
