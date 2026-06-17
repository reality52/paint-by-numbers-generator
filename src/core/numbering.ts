// ─── Number Placement ───────────────────────────────────────────────
import type { Region, Point, PaletteColor, RGB } from './types';
import { rgbToLab, labDistance, rgbToHex } from './color-utils';
import type { ProgressFn } from './quantizer';

/**
 * Assign each region a color index from the palette.
 * Finds the nearest palette color for each region's average color.
 */
export function assignColorIndices(
  regions: Region[],
  palette: RGB[]
): void {
  const labPalette = palette.map(rgbToLab);
  for (const region of regions) {
    const regionLab = rgbToLab(region.avgColor);
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let j = 0; j < labPalette.length; j++) {
      const d = labDistance(regionLab, labPalette[j]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = j;
      }
    }
    region.colorIndex = bestIdx;
  }
}

/**
 * Build palette color metadata with region counts and total area.
 */
export function buildPaletteColors(
  regions: Region[],
  palette: RGB[]
): PaletteColor[] {
  return palette.map((color, index) => {
    const matching = regions.filter(r => r.colorIndex === index);
    return {
      index,
      color,
      hex: rgbToHex(color),
      regionCount: matching.length,
      totalArea: matching.reduce((sum, r) => sum + r.area, 0),
    };
  });
}

/**
 * Place numbers at optimal positions inside each region.
 * Uses distance transform to find the point farthest from any boundary.
 */
export function placeNumbers(
  regions: Region[],
  labels: Int32Array,
  width: number,
  height: number,
  onProgress?: ProgressFn
): void {
  const total = regions.length;
  for (let i = 0; i < total; i++) {
    const center = findBestLabelPosition(regions[i], labels, width, height);
    regions[i].center = center;
    if (total > 0 && (i & 31) === 0) {
      onProgress?.((i + 1) / total);
    }
  }
  onProgress?.(1.0);
}

/**
 * Find the best position for a label inside a region.
 * Uses padded distance transform to find the medial axis point.
 * The padding ensures boundary pixels always have distance 0.
 */
function findBestLabelPosition(
  region: Region,
  labels: Int32Array,
  width: number,
  height: number
): Point {
  const { bounds, id } = region;
  const centroid = region.center;

  // Pad bounding box by 1px on each side so the distance transform
  // always has mask=0 boundary pixels to propagate from
  const pad = 1;
  const bw = bounds.width + pad * 2;
  const bh = bounds.height + pad * 2;
  const mask = new Uint8Array(bw * bh);

  for (let y = 0; y < bounds.height; y++) {
    for (let x = 0; x < bounds.width; x++) {
      const imgX = bounds.x + x;
      const imgY = bounds.y + y;
      if (imgX >= 0 && imgX < width && imgY >= 0 && imgY < height) {
        if (labels[imgY * width + imgX] === id) {
          mask[(y + pad) * bw + (x + pad)] = 1;
        }
      }
    }
  }
  // Pixels outside the padded area remain 0 (boundary for distance transform)

  // Compute Manhattan distance transform
  const INF = bw * bh + 1;
  const dist = new Int32Array(bw * bh);

  for (let i = 0; i < bw * bh; i++) {
    dist[i] = mask[i] === 0 ? 0 : INF;
  }

  // Forward pass
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const idx = y * bw + x;
      if (dist[idx] === 0) continue;
      if (x > 0) dist[idx] = Math.min(dist[idx], dist[idx - 1] + 1);
      if (y > 0) dist[idx] = Math.min(dist[idx], dist[idx - bw] + 1);
    }
  }

  // Backward pass
  for (let y = bh - 1; y >= 0; y--) {
    for (let x = bw - 1; x >= 0; x--) {
      const idx = y * bw + x;
      if (dist[idx] === 0) continue;
      if (x < bw - 1) dist[idx] = Math.min(dist[idx], dist[idx + 1] + 1);
      if (y < bh - 1) dist[idx] = Math.min(dist[idx], dist[idx + bw] + 1);
    }
  }

  // Find the pixel with maximum distance (medial axis)
  let maxDist = 0;
  let bestX = pad;
  let bestY = pad;

  for (let y = pad; y < bh - pad; y++) {
    for (let x = pad; x < bw - pad; x++) {
      const idx = y * bw + x;
      if (dist[idx] > maxDist) {
        maxDist = dist[idx];
        bestX = x;
        bestY = y;
      }
    }
  }

  // Convert back to image coordinates
  const imgX = bounds.x + (bestX - pad);
  const imgY = bounds.y + (bestY - pad);

  // Verify the result is actually inside the region
  if (imgX >= 0 && imgX < width && imgY >= 0 && imgY < height) {
    if (labels[Math.round(imgY) * width + Math.round(imgX)] === id) {
      return { x: imgX, y: imgY };
    }
  }

  // Fallback: centroid (verify it's inside)
  const cx = Math.round(centroid.x);
  const cy = Math.round(centroid.y);
  if (cx >= 0 && cx < width && cy >= 0 && cy < height && labels[cy * width + cx] === id) {
    return centroid;
  }

  // Last resort: scan bounding box for any pixel in this region
  for (let sy = 0; sy < bounds.height; sy++) {
    for (let sx = 0; sx < bounds.width; sx++) {
      const imgPx = bounds.x + sx;
      const imgPy = bounds.y + sy;
      if (imgPx >= 0 && imgPx < width && imgPy >= 0 && imgPy < height) {
        if (labels[imgPy * width + imgPx] === id) {
          return { x: imgPx, y: imgPy };
        }
      }
    }
  }

  return centroid;
}
