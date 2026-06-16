// DejaVu Sans font registration for jsPDF (Cyrillic / Unicode support)
import type { jsPDF } from 'jspdf';

const FONT_NAME = 'DejaVuSans';

/**
 * Register DejaVu Sans on a jsPDF document instance.
 * Must be called on every new jsPDF instance since addFileToVFS is instance-level.
 * Font data is lazily loaded on first call to avoid bloating the main bundle.
 */
let cachedNormal: string | undefined;
let cachedBold: string | undefined;

export async function registerDejaVuFonts(doc: jsPDF): Promise<void> {
  if (!cachedNormal) {
    const [normalMod, boldMod] = await Promise.all([
      import('./DejaVuSans-normal'),
      import('./DejaVuSans-bold'),
    ]);
    cachedNormal = normalMod.default;
    cachedBold = boldMod.default;
  }
  doc.addFileToVFS('DejaVuSans.ttf', cachedNormal!);
  doc.addFont('DejaVuSans.ttf', FONT_NAME, 'normal');
  doc.addFileToVFS('DejaVuSans-Bold.ttf', cachedBold!);
  doc.addFont('DejaVuSans-Bold.ttf', FONT_NAME, 'bold');
}

export { FONT_NAME };
