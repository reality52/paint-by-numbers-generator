// ─── Contour Detection ─────────────────────────────────────────────
import type { ContourPath, Region, Point } from './types';
import type { ProgressFn } from './quantizer';

/**
 * Detect region boundaries using marching-squares.
 * Returns closed contour paths for each region.
 */
export function detectContours(
  labels: Int32Array,
  width: number,
  height: number,
  regions: Region[],
  onProgress?: ProgressFn
): ContourPath[] {
  const contours: ContourPath[] = [];
  const total = regions.length;

  // Build a boundary map: mark pixels where a neighbor has a different label
  // Use marching-squares on the dual grid (between pixels)
  for (let i = 0; i < total; i++) {
    const region = regions[i];
    const boundaryPoints = traceRegionBoundary(labels, width, height, region.id);
    if (boundaryPoints.length > 2) {
      // Simplify for cleaner rendering (epsilon=1 keeps all detail)
      const simplified = simplifyContour(boundaryPoints, 1.0);
      region.contour = simplified;
      contours.push({ points: simplified, regionId: region.id });
    }
    if (total > 0 && (i & 31) === 0) {
      onProgress?.((i + 1) / total);
    }
  }
  onProgress?.(1.0);
  return contours;
}

/**
 * Trace the boundary of a region using marching-squares on the dual grid.
 * Produces a closed, ordered contour.
 */
function traceRegionBoundary(
  labels: Int32Array,
  width: number,
  height: number,
  regionId: number
): Point[] {
  // Build a binary grid: 1 = belongs to region, 0 = doesn't
  // Use the dual grid (width+1 × height+1 vertices between pixels)
  // A dual vertex is "inside" if the pixel to its top-left belongs to the region
  const gw = width + 1;
  const gh = height + 1;
  const grid = new Uint8Array(gw * gh);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (labels[y * width + x] === regionId) {
        // Mark the four surrounding dual vertices
        grid[y * gw + x] = 1;
        grid[y * gw + (x + 1)] = 1;
        grid[(y + 1) * gw + x] = 1;
        grid[(y + 1) * gw + (x + 1)] = 1;
      }
    }
  }

  // Find a starting edge: scan for a boundary cell
  const points: Point[] = [];
  const visited = new Set<string>();

  // Edge table for marching squares (each cell has 4 corners: TL, TR, BR, BL)
  // corner values: TL=1, TR=2, BR=4, BL=8
  // Each case maps to which edges are crossed
  // We trace along edges of the dual grid

  // Find first boundary edge
  let startX = -1, startY = -1, startEdge = -1;

  for (let y = 0; y < gh - 1 && startX < 0; y++) {
    for (let x = 0; x < gw - 1 && startX < 0; x++) {
      const tl = grid[y * gw + x];
      const tr = grid[y * gw + (x + 1)];
      const br = grid[(y + 1) * gw + (x + 1)];
      const bl = grid[(y + 1) * gw + x];
      const caseIndex = tl | (tr << 1) | (br << 2) | (bl << 3);

      // Case 0 (all outside) and 15 (all inside) have no boundary
      if (caseIndex !== 0 && caseIndex !== 15) {
        startX = x;
        startY = y;
        startEdge = 0; // start with top edge
      }
    }
  }

  if (startX < 0) return []; // region has no boundary

  // Trace the contour by walking along cell edges
  let cx = startX;
  let cy = startY;
  let edge = startEdge; // 0=top, 1=right, 2=bottom, 3=left
  let maxSteps = (gw + gh) * 4;
  const startKey = `${cx},${cy},${edge}`;    // Collect midpoint of each crossed edge as contour point
    while (maxSteps-- > 0) {
      const visitKey = `${cx},${cy},${edge}`;
      if (visited.has(visitKey) && points.length > 0) break;
      visited.add(visitKey);

      // Add midpoint of this edge
      const midX = cx + (edge === 1 ? 1 : edge === 3 ? 0 : 0.5);
      const midY = cy + (edge === 2 ? 1 : edge === 0 ? 0 : 0.5);
      points.push({ x: midX, y: midY });

      // Determine which side of the edge is "inside"
      const tl = grid[cy * gw + cx];
      const tr = grid[cy * gw + (cx + 1)];
      const br = grid[(cy + 1) * gw + (cx + 1)];
      const bl = grid[(cy + 1) * gw + cx];
      const caseIndex = tl | (tr << 1) | (br << 2) | (bl << 3);

      // Move along the boundary: turn right (keeping inside on the left)
      const next: { x: number; y: number; edge: number } | null =
        marchNextCell(caseIndex, edge, cx, cy, gw, gh);
      if (next === null) break;

    cx = next.x;
    cy = next.y;
    edge = next.edge;

    const newKey = `${cx},${cy},${edge}`;
    if (newKey === startKey) break;
  }

  // Remove duplicate of first point added when walk completes the cycle
  if (points.length > 1) {
    const first = points[0];
    const last = points[points.length - 1];
    if (first.x === last.x && first.y === last.y) {
      points.pop();
    }
  }

  return points;
}

/**
 * Marching-squares: determine next cell and edge to continue the contour.
 * Keeps the "inside" on the left side of the walk direction.
 */
function marchNextCell(
  caseIndex: number,
  currentEdge: number,
  cx: number,
  cy: number,
  gw: number,
  gh: number
): { x: number; y: number; edge: number } | null {
  // Based on marching-squares cases, determine which edge to cross next
  // We keep inside on the left → always turn right when possible

  // For each marching-squares case, define the edge traversal order
  // This ensures we trace the contour correctly
  const nextEdgeMap: Record<number, Record<number, number>> = {
    // Case 1: only TL inside
    1: { 0: 3, 1: 0, 2: 1, 3: 2 },
    // Case 2: only TR inside
    2: { 0: 1, 1: 2, 2: 3, 3: 0 },
    // Case 3: TL+TR inside
    3: { 0: 1, 1: 2, 2: 3, 3: 0 },
    // Case 4: only BR inside
    4: { 0: 2, 1: 3, 2: 0, 3: 1 },
    // Case 5: TL+BR (saddle) — ambiguous, pick one
    5: { 0: 3, 1: 0, 2: 1, 3: 2 },
    // Case 6: TR+BR inside
    6: { 0: 2, 1: 3, 2: 0, 3: 1 },
    // Case 7: TL+TR+BR (only BL outside)
    7: { 0: 2, 1: 3, 2: 0, 3: 1 },
    // Case 8: only BL inside
    8: { 0: 3, 1: 0, 2: 1, 3: 2 },
    // Case 9: TL+BL inside
    9: { 0: 3, 1: 0, 2: 1, 3: 2 },
    // Case 10: TR+BL (saddle) — ambiguous
    10: { 0: 1, 1: 2, 2: 3, 3: 0 },
    // Case 11: TL+TR+BL (only BR outside)
    11: { 0: 1, 1: 2, 2: 3, 3: 0 },
    // Case 12: BR+BL inside
    12: { 0: 3, 1: 0, 2: 1, 3: 2 },
    // Case 13: TL+BR+BL (only TR outside)
    13: { 0: 3, 1: 0, 2: 1, 3: 2 },
    // Case 14: TR+BR+BL (only TL outside)
    14: { 0: 1, 1: 2, 2: 3, 3: 0 },
  };

  const edgeMap = nextEdgeMap[caseIndex];
  if (!edgeMap) return null; // case 0 or 15 — no boundary

  const nextEdge = edgeMap[currentEdge];

  // Move to adjacent cell through the new edge
  const dx = [0, 1, 0, -1];
  const dy = [-1, 0, 1, 0];
  const nx = cx + dx[nextEdge];
  const ny = cy + dy[nextEdge];

  // Check bounds
  if (nx < 0 || ny < 0 || nx >= gw - 1 || ny >= gh - 1) return null;

  // The entry edge on the new cell is the opposite edge
  const oppositeEdge = (nextEdge + 2) % 4;

  return { x: nx, y: ny, edge: oppositeEdge };
}

/**
 * Simplify contour using Ramer-Douglas-Peucker algorithm.
 * Reduces point count while preserving shape.
 */
export function simplifyContour(points: Point[], epsilon: number): Point[] {
  if (points.length <= 2) return points;

  let maxDist = 0;
  let maxIdx = 0;
  const first = points[0];
  const last = points[points.length - 1];

  for (let i = 1; i < points.length - 1; i++) {
    const d = pointToLineDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      maxIdx = i;
    }
  }

  if (maxDist > epsilon) {
    const left = simplifyContour(points.slice(0, maxIdx + 1), epsilon);
    const right = simplifyContour(points.slice(maxIdx), epsilon);
    return left.slice(0, -1).concat(right);
  }

  return [first, last];
}

function pointToLineDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(p.x - a.x, p.y - a.y);

  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  return Math.hypot(p.x - projX, p.y - projY);
}
