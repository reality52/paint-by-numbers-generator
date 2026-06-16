// ─── SLIC Superpixel Segmentation ───────────────────────────────────
import type { LAB } from './types';
import { rgbToLab, labDistance, getRgb, getLab } from './color-utils';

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
 * @returns labelMap — Int32Array where labelMap[y*width+x] = cluster index
 */
export function slicSegment(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  numSuperpixels: number,
  compactness: number,
  iterations: number
): Int32Array {
  const pixelCount = width * height;

  // Build LAB buffer
  const labBuf = new Float32Array(pixelCount * 3);
  for (let i = 0; i < pixelCount; i++) {
    const o = i * 4;
    const lab = rgbToLab({ r: data[o], g: data[o + 1], b: data[o + 2] });
    labBuf[i * 3] = lab.l;
    labBuf[i * 3 + 1] = lab.a;
    labBuf[i * 3 + 2] = lab.b;
  }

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
        l: labBuf[lo],
        a: labBuf[lo + 1],
        b: labBuf[lo + 2],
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

        const gx = (labBuf[loR] - labBuf[loL]) ** 2 +
                   (labBuf[loR + 1] - labBuf[loL + 1]) ** 2 +
                   (labBuf[loR + 2] - labBuf[loL + 2]) ** 2;
        const gy = (labBuf[loD] - labBuf[loU]) ** 2 +
                   (labBuf[loD + 1] - labBuf[loU + 1]) ** 2 +
                   (labBuf[loD + 2] - labBuf[loU + 2]) ** 2;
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
    clusters[k].l = labBuf[bIdx * 3];
    clusters[k].a = labBuf[bIdx * 3 + 1];
    clusters[k].b = labBuf[bIdx * 3 + 2];
  }

  // Distance and label arrays
  const dist = new Float32Array(pixelCount).fill(Infinity);
  const labels = new Int32Array(pixelCount).fill(-1);

  const m = compactness;
  const invS = 1 / S;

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

          const dL = labBuf[lo] - cl.l;
          const dA = labBuf[lo + 1] - cl.a;
          const dB = labBuf[lo + 2] - cl.b;
          const dc = Math.sqrt(dL * dL + dA * dA + dB * dB);

          const dx = x - cl.x;
          const dy = y - cl.y;
          const ds = Math.sqrt(dx * dx + dy * dy);

          const D = dc + (m / S) * ds;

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
        clusters[k].l += labBuf[lo];
        clusters[k].a += labBuf[lo + 1];
        clusters[k].b += labBuf[lo + 2];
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
  }

  // Enforce connectivity — relabel small orphaned segments
  enforceConnectivity(labels, width, height, K);

  return labels;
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
