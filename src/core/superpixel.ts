// ─── SLIC Superpixel Segmentation ───────────────────────────────────
//
// When numSuperpixels > 5000, switches to a multi-resolution path:
//  1. Downscale image 2× (average pool)
//  2. Run SLIC at quarter resolution (4× fewer pixels)
//  3. Upsample labels (nearest neighbour → 2×2 blocks)
//  4. One full-resolution refinement iteration to smooth boundaries
//
// This delivers ~3-4× speedup for K > 5000 with minimal quality loss.
//
// Distance comparison uses squared CIELAB (no sqrt) when compactness=0.
import { rgbToLab } from './color-utils';
import type { ProgressFn } from './quantizer';

interface Cluster {
  l: number;
  a: number;
  b: number;
  x: number;
  y: number;
  count: number;
}

/**
 * SLIC (Simple Linear Iterative Clustering) superpixel segmentation.
 * Operates in CIELAB + xy color-spatial space.
 *
 * For K > 5000, automatically switches to multi-resolution mode
 * (2× downscale → SLIC → upsample → 1 refinement iteration).
 *
 * @returns labelMap — Int32Array where labelMap[y*width+x] = cluster index
 */
export function slicSegment(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  numSuperpixels: number,
  compactness: number,
  iterations: number,
  onProgress?: ProgressFn,
  labBuf?: Float32Array
): Int32Array {
  // Multi-resolution path for large superpixel counts
  if (numSuperpixels > 5000 && width >= 200 && height >= 200) {
    return slicMultiResolution(data, width, height, numSuperpixels, compactness, iterations, onProgress, labBuf);
  }
  return slicSegmentCore(data, width, height, numSuperpixels, compactness, iterations, onProgress, labBuf);
}

/**
 * Single-resolution SLIC (original algorithm, with sqrt-removal when m=0).
 * Called directly by the multi-resolution path for the low-res pass and
 * by slicSegment for the normal path.
 */
function slicSegmentCore(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  numSuperpixels: number,
  compactness: number,
  iterations: number,
  onProgress?: ProgressFn,
  labBuf?: Float32Array
): Int32Array {
  const pixelCount = width * height;

  // Build LAB buffer if not provided (multi-res downscaled path builds its own)
  let ownLabBuf: Float32Array | undefined;
  if (!labBuf) {
    onProgress?.(0.02);
    ownLabBuf = new Float32Array(pixelCount * 3);
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      const lab = rgbToLab({ r: data[o], g: data[o + 1], b: data[o + 2] });
      ownLabBuf[i * 3] = lab.l;
      ownLabBuf[i * 3 + 1] = lab.a;
      ownLabBuf[i * 3 + 2] = lab.b;
    }
    onProgress?.(0.10);
  } else {
    onProgress?.(0.10);
  }
  const lb = labBuf ?? ownLabBuf!;

  // Grid spacing
  const area = pixelCount;
  const S = Math.sqrt(area / numSuperpixels);

  // Initialize cluster centers on a grid
  const clusters: Cluster[] = [];
  const gridStepX = Math.max(1, Math.floor(S));
  const gridStepY = Math.max(1, Math.floor(S));

  for (let gy = gridStepY / 2; gy < height; gy += gridStepY) {
    for (let gx = gridStepX / 2; gx < width; gx += gridStepX) {
      const cx = Math.min(Math.floor(gx), width - 1);
      const cy = Math.min(Math.floor(gy), height - 1);
      const idx = cy * width + cx;
      const lo = idx * 3;
      clusters.push({
        l: lb[lo],
        a: lb[lo + 1],
        b: lb[lo + 2],
        x: cx,
        y: cy,
        count: 0,
      });
    }
  }

  const K = clusters.length;

  // Move each cluster center to the lowest gradient position in 3×3 neighborhood
  for (let k = 0; k < K; k++) {
    let minGrad = Infinity;
    let bestX = clusters[k].x;
    let bestY = clusters[k].y;

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = clusters[k].x + dx;
        const ny = clusters[k].y + dy;
        if (nx < 1 || nx >= width - 1 || ny < 1 || ny >= height - 1) continue;

        const idx = ny * width + nx;
        // Gradient approximation
        const lo = idx * 3;
        const loR = (idx + 1) * 3;
        const loL = (idx - 1) * 3;
        const loD = (idx + width) * 3;
        const loU = (idx - width) * 3;

        const gx = (lb[loR] - lb[loL]) ** 2 +
                   (lb[loR + 1] - lb[loL + 1]) ** 2 +
                   (lb[loR + 2] - lb[loL + 2]) ** 2;
        const gy = (lb[loD] - lb[loU]) ** 2 +
                   (lb[loD + 1] - lb[loU + 1]) ** 2 +
                   (lb[loD + 2] - lb[loU + 2]) ** 2;
        const grad = gx + gy;

        if (grad < minGrad) {
          minGrad = grad;
          bestX = nx;
          bestY = ny;
        }
      }
    }

    const bIdx = bestY * width + bestX;
    clusters[k].x = bestX;
    clusters[k].y = bestY;
    clusters[k].l = lb[bIdx * 3];
    clusters[k].a = lb[bIdx * 3 + 1];
    clusters[k].b = lb[bIdx * 3 + 2];
  }

  // Distance and label arrays
  const dist = new Float32Array(pixelCount).fill(Infinity);
  const labels = new Int32Array(pixelCount).fill(-1);

  const m = compactness;
  const useSqDist = m === 0; // skip sqrt when spatial term is irrelevant

  // Reserve the iteration phase (10%-92%) of SLIC progress for SLIC's main loop.
  // Connectivity enforcement fills the remaining 8%.
  const ITER_START = 0.10;
  const ITER_END = 0.92;

  for (let iter = 0; iter < iterations; iter++) {
    // Reset distances
    dist.fill(Infinity);

    // Assign pixels to nearest cluster within 2S × 2S neighborhood
    for (let k = 0; k < K; k++) {
      const cl = clusters[k];
      const xMin = Math.max(0, Math.floor(cl.x - S));
      const xMax = Math.min(width - 1, Math.ceil(cl.x + S));
      const yMin = Math.max(0, Math.floor(cl.y - S));
      const yMax = Math.min(height - 1, Math.ceil(cl.y + S));

      for (let y = yMin; y <= yMax; y++) {
        for (let x = xMin; x <= xMax; x++) {
          const idx = y * width + x;
          const lo = idx * 3;

          const dL = lb[lo] - cl.l;
          const dA = lb[lo + 1] - cl.a;
          const dB = lb[lo + 2] - cl.b;
          const dcSq = dL * dL + dA * dA + dB * dB;
          const dx = x - cl.x;
          const dy = y - cl.y;
          const D = useSqDist
            ? dcSq
            : Math.sqrt(dcSq) + (m / S) * Math.sqrt(dx * dx + dy * dy);

          if (D < dist[idx]) {
            dist[idx] = D;
            labels[idx] = k;
          }
        }
      }
    }

    // Update cluster centers
    for (let k = 0; k < K; k++) {
      clusters[k].l = 0;
      clusters[k].a = 0;
      clusters[k].b = 0;
      clusters[k].x = 0;
      clusters[k].y = 0;
      clusters[k].count = 0;
    }

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const k = labels[idx];
        if (k < 0 || k >= K) continue;

        const lo = idx * 3;
        clusters[k].l += lb[lo];
        clusters[k].a += lb[lo + 1];
        clusters[k].b += lb[lo + 2];
        clusters[k].x += x;
        clusters[k].y += y;
        clusters[k].count++;
      }
    }

    for (let k = 0; k < K; k++) {
      if (clusters[k].count > 0) {
        const inv = 1 / clusters[k].count;
        clusters[k].l *= inv;
        clusters[k].a *= inv;
        clusters[k].b *= inv;
        clusters[k].x = Math.round(clusters[k].x * inv);
        clusters[k].y = Math.round(clusters[k].y * inv);
      }
    }

    // Per-iteration progress update
    if (iterations > 0) {
      onProgress?.(ITER_START + ((iter + 1) / iterations) * (ITER_END - ITER_START));
    }
  }

  // Enforce connectivity — relabel small orphaned segments
  enforceConnectivity(labels, width, height, K);

  onProgress?.(1.0);
  return labels;
}

/**
 * Multi-resolution SLIC path for K > 5000.
 *
 * 1. Average-pool to 1/2 resolution
 * 2. Run SLIC at 1/4 pixels / 1/4 superpixels
 * 3. Nearest-neighbour upsample back to full resolution
 * 4. One full-resolution refinement-iteration to smooth blocky edges
 * 5. Connectivity enforcement
 */
function slicMultiResolution(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  numSuperpixels: number,
  compactness: number,
  iterations: number,
  onProgress?: ProgressFn,
  labBuf?: Float32Array
): Int32Array {
  const factor = 2;
  const lowW = width >> 1;
  const lowH = height >> 1;

  // 1. Downscale (0%–8%)
  onProgress?.(0.0);
  const lowData = downscaleImage(data, width, height, factor);
  onProgress?.(0.08);

  // 2. SLIC at low resolution (8%–80%)
  const lowSuperpixels = Math.max(400, Math.ceil(numSuperpixels / (factor * factor)));
  const lowIterations = Math.max(2, Math.ceil(iterations * 0.6));

  const subProgress = (frac: number) => {
    onProgress?.(0.08 + frac * 0.72);
  };

  const lowLabels = slicSegmentCore(
    lowData, lowW, lowH, lowSuperpixels, compactness, lowIterations, subProgress
  );

  // 3. Upsample (80%–85%)
  onProgress?.(0.80);
  const labels = upsampleLabels(lowLabels, lowW, lowH, width, height);
  onProgress?.(0.85);

  // 4. One full-res refinement iteration (85%–92%)
  refineLabelsOneIteration(labels, data, width, height, compactness, labBuf);
  onProgress?.(0.92);

  // 5. Connectivity enforcement
  let maxLabel = 0;
  for (let i = 0; i < labels.length; i++) { if (labels[i] > maxLabel) maxLabel = labels[i]; }
  enforceConnectivity(labels, width, height, maxLabel);

  onProgress?.(1.0);
  return labels;
}

/**
 * Average-pool an RGBA image by the given integer factor.
 */
function downscaleImage(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  factor: number
): Uint8ClampedArray {
  const dsW = Math.floor(width / factor);
  const dsH = Math.floor(height / factor);
  const out = new Uint8ClampedArray(dsW * dsH * 4);
  const n = factor * factor;

  for (let dy = 0; dy < dsH; dy++) {
    for (let dx = 0; dx < dsW; dx++) {
      const sx = dx * factor;
      const sy = dy * factor;
      let r = 0, g = 0, b = 0, a = 0;
      for (let fy = 0; fy < factor; fy++) {
        for (let fx = 0; fx < factor; fx++) {
          const o = ((sy + fy) * width + (sx + fx)) * 4;
          r += data[o];
          g += data[o + 1];
          b += data[o + 2];
          a += data[o + 3];
        }
      }
      const o = (dy * dsW + dx) * 4;
      out[o]     = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = a / n;
    }
  }
  return out;
}

/**
 * Nearest-neighbour upsample of a label map by the given factor.
 * Bit-shift mapping: dst[x,y] = src[x>>1, y>>1].
 */
function upsampleLabels(
  src: Int32Array,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Int32Array {
  const dst = new Int32Array(dstW * dstH);
  // Factor is always 2 — direct >>1 mapping
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(y >> 1, srcH - 1);
    const srcRow = sy * srcW;
    const dstRow = y * dstW;
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(x >> 1, srcW - 1);
      dst[dstRow + x] = src[srcRow + sx];
    }
  }
  return dst;
}

/**
 * One full-resolution SLIC iteration starting from existing labels.
 * Used by the multi-resolution path to smooth blocky upsampled boundaries.
 * Uses typed arrays for cluster data (not objects) for cache efficiency.
 */
function refineLabelsOneIteration(
  labels: Int32Array,
  data: Uint8ClampedArray,
  width: number,
  height: number,
  compactness: number,
  labBuf?: Float32Array
): void {
  const pixelCount = width * height;

  // Build LAB buffer if not provided (shared pipeline buffer preferred)
  let ownLabBuf: Float32Array | undefined;
  if (!labBuf) {
    ownLabBuf = new Float32Array(pixelCount * 3);
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      const lab = rgbToLab({ r: data[o], g: data[o + 1], b: data[o + 2] });
      ownLabBuf[i * 3]     = lab.l;
      ownLabBuf[i * 3 + 1] = lab.a;
      ownLabBuf[i * 3 + 2] = lab.b;
    }
  }
  const lb = labBuf ?? ownLabBuf!;

  // Find max label → cluster count
  let K = 0;
  for (let i = 0; i < pixelCount; i++) {
    if (labels[i] > K) K = labels[i];
  }
  K++;

  // Compute cluster centres from current labels (Float64 for accumulation precision)
  const cL = new Float64Array(K);
  const cA = new Float64Array(K);
  const cB = new Float64Array(K);
  const cX = new Float64Array(K);
  const cY = new Float64Array(K);
  const cCount = new Int32Array(K);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const k = labels[i];
      const lo = i * 3;
      cL[k] += lb[lo];
      cA[k] += lb[lo + 1];
      cB[k] += lb[lo + 2];
      cX[k] += x;
      cY[k] += y;
      cCount[k]++;
    }
  }

  // Pack clusters into Float32Array: [l,a,b,x,y] per cluster
  const clusters = new Float32Array(K * 5);
  for (let k = 0; k < K; k++) {
    if (cCount[k] > 0) {
      const inv = 1 / cCount[k];
      clusters[k * 5]     = cL[k] * inv;
      clusters[k * 5 + 1] = cA[k] * inv;
      clusters[k * 5 + 2] = cB[k] * inv;
      clusters[k * 5 + 3] = cX[k] * inv;
      clusters[k * 5 + 4] = cY[k] * inv;
    }
  }

  // One assignment pass
  const S = Math.sqrt(pixelCount / K);
  const m = compactness;
  const dist = new Float32Array(pixelCount).fill(Infinity);

  for (let k = 0; k < K; k++) {
    if (cCount[k] === 0) continue;

    const cl = clusters[k * 5];
    const ca = clusters[k * 5 + 1];
    const cb = clusters[k * 5 + 2];
    const cx = clusters[k * 5 + 3];
    const cy = clusters[k * 5 + 4];

    const xMin = Math.max(0, Math.floor(cx - S));
    const xMax = Math.min(width - 1, Math.ceil(cx + S));
    const yMin = Math.max(0, Math.floor(cy - S));
    const yMax = Math.min(height - 1, Math.ceil(cy + S));

    for (let y = yMin; y <= yMax; y++) {
      for (let x = xMin; x <= xMax; x++) {
        const i = y * width + x;
        const lo = i * 3;
        const dL = lb[lo] - cl;
        const dA = lb[lo + 1] - ca;
        const dB = lb[lo + 2] - cb;
        const dcSq = dL * dL + dA * dA + dB * dB;
        const dx = x - cx;
        const dy = y - cy;
        const D = m === 0
          ? dcSq
          : Math.sqrt(dcSq) + (m / S) * Math.sqrt(dx * dx + dy * dy);
        if (D < dist[i]) {
          dist[i] = D;
          labels[i] = k;
        }
      }
    }
  }
}

/**
 * Remove disconnected segments and merge small ones into neighbors.
 */
function enforceConnectivity(labels: Int32Array, width: number, height: number, _K: number): void {
  const pixelCount = width * height;
  const MIN_SIZE = Math.max(10, Math.floor(pixelCount / 5000));
  const visited = new Uint8Array(pixelCount);

  // Find contiguous segments per label
  for (let i = 0; i < pixelCount; i++) {
    if (visited[i]) continue;

    const label = labels[i];
    const segment: number[] = [];
    const queue = [i];
    visited[i] = 1;

    while (queue.length > 0) {
      const cur = queue.pop()!;
      segment.push(cur);
      const cx = cur % width;
      const cy = (cur - cx) / width;

      // 4-connected neighbors
      const neighbors = [
        cx > 0 ? cur - 1 : -1,
        cx < width - 1 ? cur + 1 : -1,
        cy > 0 ? cur - width : -1,
        cy < height - 1 ? cur + width : -1,
      ];

      for (const n of neighbors) {
        if (n >= 0 && !visited[n] && labels[n] === label) {
          visited[n] = 1;
          queue.push(n);
        }
      }
    }

    // If segment is too small, merge into most common neighbor
    if (segment.length < MIN_SIZE) {
      const neighborCounts = new Map<number, number>();
      for (const px of segment) {
        const px_x = px % width;
        const px_y = (px - px_x) / width;
        const neighbors = [
          px_x > 0 ? px - 1 : -1,
          px_x < width - 1 ? px + 1 : -1,
          px_y > 0 ? px - width : -1,
          px_y < height - 1 ? px + width : -1,
        ];
        for (const n of neighbors) {
          if (n >= 0 && labels[n] !== label) {
            neighborCounts.set(labels[n], (neighborCounts.get(labels[n]) ?? 0) + 1);
          }
        }
      }

      // Find most common neighbor
      let bestNeighbor = -1;
      let bestCount = 0;
      for (const [nb, cnt] of neighborCounts) {
        if (cnt > bestCount) {
          bestCount = cnt;
          bestNeighbor = nb;
        }
      }

      if (bestNeighbor >= 0) {
        for (const px of segment) {
          labels[px] = bestNeighbor;
        }
      }
    }
  }
}
