// ─── Diamond Mosaic Renderer ────────────────────────────────────────
import type { ProcessedImage, DiamondMosaicConfig, PaletteColor, RGB } from '../core/types';
import { rgbToLab, labDistance, rgbToHex, rgbToHex as toHex } from '../core/color-utils';
import { quantizeColors, refinePalette } from '../core/quantizer';

interface DiamondCell {
  colorIndex: number;
  x: number;
  y: number;
}

/**
 * Generate and render a diamond mosaic pattern.
 */
export function renderDiamondMosaic(
  image: ProcessedImage,
  canvas: HTMLCanvasElement,
  config: DiamondMosaicConfig
): PaletteColor[] {
  const { working } = image;
  const { data, width, height } = working;

  // Step 1: Quantize to palette
  const { palette: rawPalette, indexed } = quantizeColors(
    data, width, height, config.numColors, false
  );
  const { palette } = refinePalette(data, rawPalette, indexed, 3);

  // Step 2: Grid dimensions
  const dSize = config.diamondSize;
  const gap = config.gap;
  const cellSize = dSize + gap;
  const gridW = Math.ceil(width / dSize);
  const gridH = Math.ceil(height / dSize);

  // Canvas dimensions
  const canvasW = gridW * cellSize + gap;
  const canvasH = gridH * cellSize + gap;

  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d')!;

  // Background
  ctx.fillStyle = config.backgroundColor;
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Step 3: Map each grid cell to dominant color
  const labPalette = palette.map(rgbToLab);
  const cells: DiamondCell[] = [];

  for (let gy = 0; gy < gridH; gy++) {
    for (let gx = 0; gx < gridW; gx++) {
      // Sample center of the grid cell
      const cx = Math.min(Math.floor((gx + 0.5) * dSize), width - 1);
      const cy = Math.min(Math.floor((gy + 0.5) * dSize), height - 1);
      const idx = cy * width + cx;
      const o = idx * 4;
      const sampleRgb: RGB = { r: data[o], g: data[o + 1], b: data[o + 2] };
      const sampleLab = rgbToLab(sampleRgb);

      // Average color in the cell area
      let sumL = 0, sumA = 0, sumB = 0, count = 0;
      const startX = gx * dSize;
      const startY = gy * dSize;
      const endX = Math.min(startX + dSize, width);
      const endY = Math.min(startY + dSize, height);

      for (let y = startY; y < endY; y++) {
        for (let x = startX; x < endX; x++) {
          const ci = y * width + x;
          const co = ci * 4;
          const lab = rgbToLab({ r: data[co], g: data[co + 1], b: data[co + 2] });
          sumL += lab.l;
          sumA += lab.a;
          sumB += lab.b;
          count++;
        }
      }

      const avgLab = { l: sumL / count, a: sumA / count, b: sumB / count };

      // Find nearest palette color
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let j = 0; j < labPalette.length; j++) {
        const d = labDistance(avgLab, labPalette[j]);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = j;
        }
      }

      cells.push({ colorIndex: bestIdx, x: gx, y: gy });
    }
  }

  // Step 4: Draw diamonds
  for (const cell of cells) {
    const px = cell.x * cellSize + gap;
    const py = cell.y * cellSize + gap;
    const color = palette[cell.colorIndex];

    drawDiamond(ctx, px, py, dSize, color, config.shape);
  }

  // Step 5: Draw numbers on diamonds (if enabled)
  if (config.showNumbers) {
    const fontSize = Math.max(6, Math.floor(dSize * 0.45));
    ctx.font = `bold ${fontSize}px Inter, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    for (const cell of cells) {
      const px = cell.x * cellSize + gap + dSize / 2;
      const py = cell.y * cellSize + gap + dSize / 2;
      const color = palette[cell.colorIndex];
      const lum = (0.299 * color.r + 0.587 * color.g + 0.114 * color.b) / 255;

      ctx.fillStyle = lum > 0.5 ? '#000' : '#fff';
      ctx.fillText(String(cell.colorIndex + 1), px, py);
    }
  }

  // Build palette metadata
  const cellCounts = new Array(palette.length).fill(0);
  for (const cell of cells) cellCounts[cell.colorIndex]++;

  return palette.map((color, index) => ({
    index,
    color,
    hex: rgbToHex(color),
    regionCount: 1,
    totalArea: cellCounts[index],
  }));
}

/**
 * Draw a single diamond (round or square).
 */
function drawDiamond(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: RGB,
  shape: 'round' | 'square'
): void {
  ctx.fillStyle = rgbToHex(color);

  if (shape === 'round') {
    ctx.beginPath();
    ctx.arc(x + size / 2, y + size / 2, size / 2 - 1, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.fillRect(x, y, size, size);
  }
}
