// ─── Region Merging ─────────────────────────────────────────────────
import type { RGB, Region, Rect } from './types';
import { rgbToLab, labDistance, getRgb } from './color-utils';
import type { ProgressFn } from './quantizer';

/**
 * Merge superpixel regions by color similarity.
 * Adjacent superpixels with LAB distance < threshold are merged.
 *
 * @param labels - superpixel label map (modified in-place)
 * @param data   - original image pixel data
 * @param width  - image width
 * @param height - image height
 * @param threshold - max LAB distance for merging
 * @param minArea   - minimum region area; smaller regions are merged greedily
 */
export function mergeRegions(
  labels: Int32Array,
  data: Uint8ClampedArray,
  width: number,
  height: number,
  threshold: number,
  minArea: number,
  boundaryMap?: Uint8Array,
  onProgress?: ProgressFn
): void {
  const pixelCount = width * height;

  // 1. Compute average LAB per unique label (the dominant pass for very large images)
  onProgress?.(0.0);
  const labelSet = new Set<number>();
  for (let i = 0; i < pixelCount; i++) labelSet.add(labels[i]);
  const labelList = Array.from(labelSet).sort((a, b) => a - b);

  const labelToIdx = new Map<number, number>();
  labelList.forEach((l, i) => labelToIdx.set(l, i));

  const n = labelList.length;
  const sumL = new Float64Array(n);
  const sumA = new Float64Array(n);
  const sumB = new Float64Array(n);
  const areaArr = new Int32Array(n);

  for (let i = 0; i < pixelCount; i++) {
    const idx = labelToIdx.get(labels[i])!;
    const o = i * 4;
    const lab = rgbToLab({ r: data[o], g: data[o + 1], b: data[o + 2] });
    sumL[idx] += lab.l;
    sumA[idx] += lab.a;
    sumB[idx] += lab.b;
    areaArr[idx]++;
  }

  const avgLab = new Array<{ l: number; a: number; b: number }>(n);
  for (let i = 0; i < n; i++) {
    if (areaArr[i] > 0) {
      avgLab[i] = {
        l: sumL[i] / areaArr[i],
        a: sumA[i] / areaArr[i],
        b: sumB[i] / areaArr[i],
      };
    } else {
      avgLab[i] = { l: 50, a: 0, b: 0 };
    }
  }

  // 2. Build adjacency map (4-connected)
  const adj = new Map<number, Set<number>>();
  for (let i = 0; i < n; i++) adj.set(i, new Set());

  const PROGRESS_EVERY_ROWS = Math.max(1, Math.floor(height / 50));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const li = labelToIdx.get(labels[idx])!;
      if (x < width - 1) {
        const ri = labelToIdx.get(labels[idx + 1])!;
        if (li !== ri) {
          // If boundary map exists, skip adjacency across boundary pixels
          if (boundaryMap && (boundaryMap[idx] || boundaryMap[idx + 1])) continue;
          adj.get(li)!.add(ri);
          adj.get(ri)!.add(li);
        }
      }
      if (y < height - 1) {
        const bi = labelToIdx.get(labels[idx + width])!;
        if (li !== bi) {
          if (boundaryMap && (boundaryMap[idx] || boundaryMap[idx + width])) continue;
          adj.get(li)!.add(bi);
          adj.get(bi)!.add(li);
        }
      }
    }
    if (y % PROGRESS_EVERY_ROWS === 0) {
      // Build phase uses 0%-55% of the merge range
      onProgress?.(0.55 * (y / height));
    }
  }

  // 3. Union-Find for merging
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;

  function find(x: number): number {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  }

  function union(a: number, b: number): void {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  }

  // Merge adjacent pairs with LAB distance < threshold
  for (let i = 0; i < n; i++) {
    for (const j of adj.get(i)!) {
      if (j <= i) continue; // avoid duplicate pairs
      const d = labDistance(avgLab[i], avgLab[j]);
      if (d < threshold) {
        union(i, j);
      }
    }
  }

  // Merge small regions greedily into most similar neighbor
  for (let pass = 0; pass < 5; pass++) {
    let anyMerged = false;
    for (let i = 0; i < n; i++) {
      const ri = find(i);
      if (areaArr[ri] >= minArea) continue;

      let bestNeighbor = -1;
      let bestDist = Infinity;
      for (const j of adj.get(i)!) {
        const rj = find(j);
        if (rj === ri) continue;
        const d = labDistance(avgLab[ri], avgLab[rj]);
        if (d < bestDist) {
          bestDist = d;
          bestNeighbor = rj;
        }
      }

      if (bestNeighbor >= 0) {
        union(ri, bestNeighbor);
        areaArr[bestNeighbor] += areaArr[ri];
        areaArr[ri] = 0;
        anyMerged = true;
      }
    }
    if (!anyMerged) break;
  }

  // 4. Relabel pixels
  onProgress?.(0.85);
  for (let i = 0; i < pixelCount; i++) {
    const idx = labelToIdx.get(labels[i])!;
    labels[i] = labelList[find(idx)];
  }

  // 5. Compact labels to 0..N-1
  compactLabels(labels, pixelCount);
  onProgress?.(1.0);
}

/**
 * Relabel so labels are contiguous 0..N-1
 */
export function compactLabels(labels: Int32Array, pixelCount: number): Map<number, number> {
  const uniqueLabels = new Set<number>();
  for (let i = 0; i < pixelCount; i++) uniqueLabels.add(labels[i]);

  const sorted = Array.from(uniqueLabels).sort((a, b) => a - b);
  const remap = new Map<number, number>();
  sorted.forEach((oldLabel, newIdx) => remap.set(oldLabel, newIdx));

  for (let i = 0; i < pixelCount; i++) {
    labels[i] = remap.get(labels[i])!;
  }
  return remap;
}

/**
 * Extract region metadata from a label map.
 */
export function extractRegions(
  labels: Int32Array,
  data: Uint8ClampedArray,
  width: number,
  height: number
): Region[] {
  const pixelCount = width * height;
  const numLabels = labels.reduce((max, l) => Math.max(max, l), 0) + 1;

  const sumR = new Float64Array(numLabels);
  const sumG = new Float64Array(numLabels);
  const sumB = new Float64Array(numLabels);
  const areaArr = new Int32Array(numLabels);
  const minX = new Int32Array(numLabels).fill(width);
  const minY = new Int32Array(numLabels).fill(height);
  const maxX = new Int32Array(numLabels).fill(0);
  const maxY = new Int32Array(numLabels).fill(0);
  const sumX = new Float64Array(numLabels);
  const sumY = new Float64Array(numLabels);
  const seen = new Uint8Array(numLabels);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const label = labels[idx];
      const o = idx * 4;
      sumR[label] += data[o];
      sumG[label] += data[o + 1];
      sumB[label] += data[o + 2];
      sumX[label] += x;
      sumY[label] += y;
      areaArr[label]++;
      if (x < minX[label]) minX[label] = x;
      if (x > maxX[label]) maxX[label] = x;
      if (y < minY[label]) minY[label] = y;
      if (y > maxY[label]) maxY[label] = y;
      seen[label] = 1;
    }
  }

  const regions: Region[] = [];
  for (let l = 0; l < numLabels; l++) {
    if (!seen[l] || areaArr[l] === 0) continue;
    const area = areaArr[l];
    regions.push({
      id: l,
      colorIndex: 0,
      avgColor: {
        r: Math.round(sumR[l] / area),
        g: Math.round(sumG[l] / area),
        b: Math.round(sumB[l] / area),
      },
      area,
      bounds: {
        x: minX[l],
        y: minY[l],
        width: maxX[l] - minX[l] + 1,
        height: maxY[l] - minY[l] + 1,
      },
      center: {
        x: Math.round(sumX[l] / area),
        y: Math.round(sumY[l] / area),
      },
      contour: [],
    });
  }

  return regions;
}
