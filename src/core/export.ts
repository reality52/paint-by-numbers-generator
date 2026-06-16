// ─── Export Utilities ────────────────────────────────────────────────
import { jsPDF } from 'jspdf';
import { registerDejaVuFonts, FONT_NAME } from '../fonts/register-fonts';

/**
 * Check if File System Access API (Save As dialog) is available.
 */
function supportsFileSystemAccess(): boolean {
  return typeof window !== 'undefined' && 'showSaveFilePicker' in window;
}

/**
 * Download canvas content as PNG file.
 * Uses native Save As dialog when available, falls back to browser download.
 * Returns the chosen file name (or undefined if cancelled / fell back).
 */
export async function downloadAsPng(canvas: HTMLCanvasElement, filename: string): Promise<string | undefined | null> {
  const blob = await new Promise<Blob | null>(resolve =>
    canvas.toBlob(resolve, 'image/png')
  );
  if (!blob) return null; // blob creation failed

  if (supportsFileSystemAccess()) {
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName: filename,
        types: [{
          description: 'PNG Image',
          accept: { 'image/png': ['.png'] },
        }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return handle.name;
    } catch {
      return undefined; // user cancelled
    }
  }

  // Fallback — triggers browser download
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
  return undefined;
}

/**
 * Copy canvas to clipboard as PNG.
 */
export async function copyToClipboard(canvas: HTMLCanvasElement): Promise<boolean> {
  try {
    const blob = await new Promise<Blob | null>(resolve =>
      canvas.toBlob(resolve, 'image/png')
    );
    if (!blob) return false;

    await navigator.clipboard.write([
      new ClipboardItem({ 'image/png': blob }),
    ]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Print the canvas content via a new window.
 */
export function printCanvas(canvas: HTMLCanvasElement, title: string): void {
  const dataUrl = canvas.toDataURL('image/png');
  const printWindow = window.open('', '_blank');
  if (!printWindow) return;

  const script = '<' + 'script>' +
    'window.onload = function() {' +
    '  window.print();' +
    '  window.onafterprint = function() { window.close(); };' +
    '};' +
    '</' + 'script>';

  printWindow.document.write(
    '<!DOCTYPE html>' +
    '<html><head><title>' + title + '</title>' +
    '<style>' +
    '@page { margin: 1cm; }' +
    'body { margin: 0; display: flex; justify-content: center; align-items: center; min-height: 100vh; }' +
    'img { max-width: 100%; max-height: 100vh; object-fit: contain; }' +
    '</style></head><body>' +
    '<img src="' + dataUrl + '" />' +
    script +
    '</body></html>'
  );
  printWindow.document.close();
}

// ─── PDF Export ─────────────────────────────────────────────────────

export type PaperSize = 'a4' | 'a3' | 'letter';
export type Orientation = 'portrait' | 'landscape';

/** Paper dimensions in mm */
const PAPER_MM: Record<PaperSize, { w: number; h: number }> = {
  a4:     { w: 210,   h: 297 },
  a3:     { w: 297,   h: 420 },
  letter: { w: 215.9, h: 279.4 },
};

/** Margin around the image on each page (mm) */
const MARGIN_MM = 10;

export interface PaletteExportItem {
  index: number;
  hex: string;
  color: { r: number; g: number; b: number };
}

export interface PdfExportOptions {
  paperSize: PaperSize;
  orientation: Orientation;
  title?: string;
  filename?: string;
  showPalette?: boolean;
  paletteData?: PaletteExportItem[];
}

/**
 * Export a canvas as a properly laid-out PDF.
 *
 * Page 1: image only, scaled to fill the page while preserving aspect ratio.
 * Page 2 (optional): title (filename) and palette.
 * Page numbers appear at the bottom of every page.
 */
export async function exportAsPdf(
  canvas: HTMLCanvasElement,
  options: PdfExportOptions
): Promise<string | undefined> {
  const { paperSize, orientation, title, filename, showPalette, paletteData } = options;
  const pdfFilename = filename || 'paint-by-numbers.pdf';
  const paper = PAPER_MM[paperSize];

  const doc = new jsPDF({
    orientation,
    unit: 'mm',
    format: [paper.w, paper.h],
  });

  await registerDejaVuFonts(doc);

  const pageW = orientation === 'portrait' ? paper.w : paper.h;
  const pageH = orientation === 'portrait' ? paper.h : paper.w;

  const contentW = pageW - MARGIN_MM * 2;
  const contentH = pageH - MARGIN_MM * 2;

  // ── Page 1: Image (maximized, no title) ───────────────────────

  const imgAspect = canvas.width / canvas.height;
  let imgW = contentW;
  let imgH = imgW / imgAspect;

  if (imgH > contentH) {
    imgH = contentH;
    imgW = imgH * imgAspect;
  }
  if (imgW > contentW) {
    imgW = contentW;
    imgH = imgW / imgAspect;
  }

  const imgX = MARGIN_MM + (contentW - imgW) / 2;
  const imgY = MARGIN_MM + (contentH - imgH) / 2;

  const imgDataUrl = canvas.toDataURL('image/png');
  doc.addImage(imgDataUrl, 'PNG', imgX, imgY, imgW, imgH);

  // ── Page 2: Title + Palette ───────────────────────────────────

  if (showPalette && paletteData && paletteData.length > 0) {
    const paletteCols = Math.max(1, Math.floor((contentW + 4) / 18));
    addPalettePage(doc, paletteData, pageW, pageH, contentW, paletteCols, title);
  }

  // ── Page numbers ───────────────────────────────────────────────

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFontSize(9);
    doc.setFont(FONT_NAME, 'normal');
    doc.setTextColor(150, 150, 150);
    doc.text(
      String(i) + ' / ' + String(totalPages),
      pageW / 2,
      pageH - 4,
      { align: 'center' }
    );
  }

  // Try native Save As dialog
  if (supportsFileSystemAccess()) {
    try {
      const handle = await (window as any).showSaveFilePicker({
        suggestedName: pdfFilename,
        types: [{
          description: 'PDF Document',
          accept: { 'application/pdf': ['.pdf'] },
        }],
      });
      const blob = doc.output('blob');
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return handle.name;
    } catch {
      return undefined; // user cancelled
    }
  }

  // Fallback
  doc.save(pdfFilename);
  return undefined;
}

/**
 * Add a dedicated palette page to the PDF.
 */
function addPalettePage(
  doc: jsPDF,
  palette: PaletteExportItem[],
  pageW: number,
  pageH: number,
  contentW: number,
  cols: number,
  title?: string
): void {
  doc.addPage();
  let y = MARGIN_MM + 4;

  // Title (filename)
  if (title) {
    doc.setFontSize(16);
    doc.setFont(FONT_NAME, 'bold');
    doc.setTextColor(0, 0, 0);
    doc.text(title, pageW / 2, y, { align: 'center' });
    y += 12;
  }

  doc.setFontSize(14);
  doc.setFont(FONT_NAME, 'bold');
  doc.setTextColor(0, 0, 0);
  doc.text('Палитра цветов', pageW / 2, y, { align: 'center' });
  y += 12;

  drawPalette(doc, palette, MARGIN_MM, y, contentW, cols);
}

/**
 * Draw the color palette as a grid of swatches with numbers and hex codes.
 */
function drawPalette(
  doc: jsPDF,
  palette: PaletteExportItem[],
  x: number,
  y: number,
  _maxWidth: number,
  cols: number
): void {
  const swatchW = 14;
  const swatchH = 8;
  const gapX = 4;
  const gapY = 6;

  doc.setFontSize(8);

  for (let i = 0; i < palette.length; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const sx = x + col * (swatchW + gapX);
    const sy = y + row * (swatchH + gapY + 6);

    // Number above swatch
    doc.setTextColor(0, 0, 0);
    doc.setFont(FONT_NAME, 'bold');
    doc.text(String(palette[i].index + 1), sx + swatchW / 2, sy - 1.5, { align: 'center' });

    // Color swatch
    doc.setFillColor(palette[i].color.r, palette[i].color.g, palette[i].color.b);
    doc.setDrawColor(80, 80, 80);
    doc.setLineWidth(0.3);
    doc.rect(sx, sy, swatchW, swatchH, 'FD');

    // Hex below swatch
    doc.setTextColor(100, 100, 100);
    doc.setFont(FONT_NAME, 'normal');
    doc.text(palette[i].hex, sx + swatchW / 2, sy + swatchH + 3.5, { align: 'center' });
  }
}
