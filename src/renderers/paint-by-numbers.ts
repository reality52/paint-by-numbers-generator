// ─── Paint-by-Numbers Renderer ──────────────────────────────────────
import type { ProcessingResult, ProcessingConfig, Region, PaletteColor } from '../core/types';
import { rgbToHex, luminance } from '../core/color-utils';

/**
 * Render the paint-by-numbers result onto a canvas.
 * Can render preview (on-screen) or high-res export.
 */
export function renderPaintByNumbers(
  result: ProcessingResult,
  target: HTMLCanvasElement,
  config: {
    showColors: boolean;
    showNumbers: boolean;
    showPalette: boolean;
    scale: number;
    backgroundColor: string;
  }
): void {
  const { regions, contours, palette, labelMap, width, height } = result;
  const scale = config.scale;

  // Main image area
  const imgW = width * scale;
  const imgH = height * scale;

  // Palette area (below the image)
  const paletteRowHeight = 30 * scale;
  const paletteCols = Math.min(palette.length, 8);
  const paletteRows = Math.ceil(palette.length / paletteCols);
  const paletteAreaHeight = config.showPalette ? (paletteRows * paletteRowHeight + 20 * scale) : 0;

  const totalW = imgW;
  const totalH = imgH + paletteAreaHeight;

  target.width = totalW;
  target.height = totalH;

  const ctx = target.getContext('2d')!;
  ctx.fillStyle = config.backgroundColor;
  ctx.fillRect(0, 0, totalW, totalH);

  // Draw region fills
  if (config.showColors) {
    drawRegionFills(ctx, result, scale);
  }

  // Draw contour outlines
  drawContours(ctx, result, scale);

  // Draw AI-detected object boundaries (black, same thickness as contours)
  if (result.aiBoundaryMap) {
    drawAiBoundaries(ctx, result, scale);
  }

  // Draw numbers
  if (config.showNumbers) {
    drawNumbers(ctx, result, scale);
  }

  // Draw palette legend
  if (config.showPalette) {
    drawPalette(ctx, palette, totalW, imgH, scale);
  }
}

/**
 * Draw filled regions with their palette colors.
 * Uses a precomputed lookup table for O(1) per-pixel color mapping.
 */
function drawRegionFills(
  ctx: CanvasRenderingContext2D,
  result: ProcessingResult,
  scale: number
): void {
  const { regions, labelMap, palette, width, height } = result;

  // Build label→colorIndex lookup (O(regions), then O(1) per pixel)
  let maxLabel = 0;
  for (let i = 0; i < labelMap.length; i++) {
    if (labelMap[i] > maxLabel) maxLabel = labelMap[i];
  }
  const labelToColorIdx = new Int32Array(maxLabel + 1).fill(-1);
  for (const region of regions) {
    labelToColorIdx[region.id] = region.colorIndex;
  }

  // Create an offscreen canvas for the fill
  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const offCtx = offscreen.getContext('2d')!;
  const imgData = offCtx.createImageData(width, height);
  const pixels = imgData.data;

  for (let i = 0; i < width * height; i++) {
    const colorIdx = labelToColorIdx[labelMap[i]];
    if (colorIdx >= 0) {
      const color = palette[colorIdx]?.color;
      if (color) {
        const o = i * 4;
        pixels[o] = color.r;
        pixels[o + 1] = color.g;
        pixels[o + 2] = color.b;
        pixels[o + 3] = 255;
      }
    }
  }

  offCtx.putImageData(imgData, 0, 0);

  // Draw scaled
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(offscreen, 0, 0, width * scale, height * scale);
}

/**
 * Draw contour outlines by scanning the label map for boundary pixels.
 * This is more reliable than marching-squares and produces pixel-perfect contours.
 */
function drawContours(
  ctx: CanvasRenderingContext2D,
  result: ProcessingResult,
  scale: number
): void {
  const { labelMap, width, height, config } = result;
  const thickness = Math.max(1, config.contourThickness);

  // Create offscreen canvas for contour pixels
  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const offCtx = offscreen.getContext('2d')!;
  const imgData = offCtx.createImageData(width, height);
  const pixels = imgData.data;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      const label = labelMap[idx];

      // Check 4-connected neighbors for a different label
      const isBoundary =
        (x > 0 && labelMap[idx - 1] !== label) ||
        (x < width - 1 && labelMap[idx + 1] !== label) ||
        (y > 0 && labelMap[idx - width] !== label) ||
        (y < height - 1 && labelMap[idx + width] !== label);

      if (isBoundary) {
        const o = idx * 4;
        pixels[o] = 0;
        pixels[o + 1] = 0;
        pixels[o + 2] = 0;
        pixels[o + 3] = 255;
      }
    }
  }

  // For thicker contours, dilate the boundary by 1px in each direction
  if (thickness >= 2) {
    const copy = new Uint8ClampedArray(pixels);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const o = idx * 4;
        if (copy[o + 3] === 0) {
          // Check if any neighbor is a boundary pixel
          const hasNeighbor =
            (x > 0 && copy[(idx - 1) * 4 + 3] === 255) ||
            (x < width - 1 && copy[(idx + 1) * 4 + 3] === 255) ||
            (y > 0 && copy[(idx - width) * 4 + 3] === 255) ||
            (y < height - 1 && copy[(idx + width) * 4 + 3] === 255);
          if (hasNeighbor) {
            pixels[o] = 0;
            pixels[o + 1] = 0;
            pixels[o + 2] = 0;
            pixels[o + 3] = 255;
          }
        }
      }
    }
  }

  offCtx.putImageData(imgData, 0, 0);

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(offscreen, 0, 0, width * scale, height * scale);
}

/**
 * Draw AI-detected object boundaries as red contour lines.
 */
function drawAiBoundaries(
  ctx: CanvasRenderingContext2D,
  result: ProcessingResult,
  scale: number
): void {
  const { aiBoundaryMap, width, height, config } = result;
  if (!aiBoundaryMap) return;

  const thickness = Math.max(0, Math.round(config.contourThickness * 0.5));

  const offscreen = document.createElement('canvas');
  offscreen.width = width;
  offscreen.height = height;
  const offCtx = offscreen.getContext('2d')!;
  const imgData = offCtx.createImageData(width, height);
  const pixels = imgData.data;

  for (let i = 0; i < width * height; i++) {
    if (aiBoundaryMap[i]) {
      const o = i * 4;
      pixels[o] = 0;
      pixels[o + 1] = 0;
      pixels[o + 2] = 0;
      pixels[o + 3] = 255;
    }
  }

  // For thicker AI contours, dilate by 1px (same single-pass as drawContours)
  if (thickness >= 2) {
    const copy = new Uint8ClampedArray(pixels);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = y * width + x;
        const o = idx * 4;
        if (copy[o + 3] === 0) {
          const hasNeighbor =
            (x > 0 && copy[(idx - 1) * 4 + 3] === 255) ||
            (x < width - 1 && copy[(idx + 1) * 4 + 3] === 255) ||
            (y > 0 && copy[(idx - width) * 4 + 3] === 255) ||
            (y < height - 1 && copy[(idx + width) * 4 + 3] === 255);
          if (hasNeighbor) {
            pixels[o] = 0;
            pixels[o + 1] = 0;
            pixels[o + 2] = 0;
            pixels[o + 3] = 255;
          }
        }
      }
    }
  }

  offCtx.putImageData(imgData, 0, 0);

  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(offscreen, 0, 0, width * scale, height * scale);
}

/**
 * Draw region numbers at their optimal positions.
 * Every region gets a number. Font size adapts to region size.
 */
function drawNumbers(
  ctx: CanvasRenderingContext2D,
  result: ProcessingResult,
  scale: number
): void {
  const { regions, config } = result;
  const baseFontSize = Math.max(8, config.numberFontSize * scale);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const region of regions) {
    // Skip only truly degenerate regions (1-2 pixels)
    if (region.area < 3) continue;

    // Adapt font size to region size — fit inside the bounding box
    const regionW = region.bounds.width * scale;
    const regionH = region.bounds.height * scale;
    const maxFontForRegion = Math.min(regionW, regionH) * 0.45;
    // Skip regions too small for any readable number
    if (maxFontForRegion < 5) continue;
    const fontSize = Math.min(baseFontSize, Math.max(6, maxFontForRegion));

    ctx.font = `bold ${fontSize}px Inter, sans-serif`;

    const label = String(region.colorIndex + 1);
    const x = region.center.x * scale;
    const y = region.center.y * scale;

    // Background circle for readability
    const textMetrics = ctx.measureText(label);
    const textWidth = textMetrics.width;
    const radius = Math.max(fontSize * 0.7, textWidth * 0.7);

    ctx.fillStyle = 'rgba(255,255,255,0.8)';
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();

    // Number text
    ctx.fillStyle = '#000000';
    ctx.fillText(label, x, y);
  }
}

/**
 * Draw the color palette legend below the image.
 */
function drawPalette(
  ctx: CanvasRenderingContext2D,
  palette: PaletteColor[],
  totalWidth: number,
  offsetY: number,
  scale: number
): void {
  const cellW = 36 * scale;
  const cellH = 26 * scale;
  const gap = 6 * scale;
  const fontSize = Math.max(10, 12 * scale);
  const labelSize = Math.max(8, 10 * scale);

  const cols = Math.min(palette.length, Math.floor(totalWidth / (cellW + gap)));
  const startX = (totalWidth - cols * (cellW + gap)) / 2;
  const startY = offsetY + 10 * scale;

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (let i = 0; i < palette.length; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const x = startX + col * (cellW + gap);
    const y = startY + row * (cellH + gap * 2);

    // Color swatch
    ctx.fillStyle = palette[i].hex;
    ctx.fillRect(x, y, cellW, cellH);

    // Border
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 1 * scale;
    ctx.strokeRect(x, y, cellW, cellH);

    // Number label above
    ctx.font = `bold ${fontSize}px Inter, sans-serif`;
    ctx.fillStyle = '#000';
    ctx.fillText(String(i + 1), x + cellW / 2, y - 6 * scale);

    // Hex code below
    ctx.font = `${labelSize}px Inter, sans-serif`;
    ctx.fillStyle = '#666';
    ctx.fillText(palette[i].hex, x + cellW / 2, y + cellH + 8 * scale);
  }
}
