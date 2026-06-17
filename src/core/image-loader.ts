// ─── Image Loader ───────────────────────────────────────────────────
import type { ProcessedImage, ImageData as AppImageData } from './types';
import { DEFAULT_MAX_WORKING_WIDTH } from './types';

/**
 * Create an app ImageData wrapper from a canvas
 */
function wrapCanvas(canvas: HTMLCanvasElement): AppImageData {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return {
    canvas,
    ctx,
    data: imageData.data,
    width: canvas.width,
    height: canvas.height,
  };
}

/**
 * Load an image file into a ProcessedImage.
 *
 * @param maxWidth  Max working width in pixels. 0 or Infinity = no downscale.
 *                  Images wider than this are uniformly downscaled before the
 *                  pipeline for speed/memory. The original full-res canvas is
 *                  always preserved for high-quality export.
 */
export async function loadImage(file: File, maxWidth: number = DEFAULT_MAX_WORKING_WIDTH): Promise<ProcessedImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Не удалось декодировать изображение'));
      img.onload = () => {
        const capEnabled = Number.isFinite(maxWidth) && maxWidth > 0;
        const needDownscale = capEnabled && img.width > maxWidth;

        if (!needDownscale) {
          // No downscale — single canvas for both `working` and `original`.
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
          ctx.drawImage(img, 0, 0);
          const imageData = wrapCanvas(canvas);
          resolve({
            original: imageData,
            working: imageData,
            scale: 1,
          });
          return;
        }

        // Downscale path — keep the original full-resolution canvas
        // around so high-quality export is still possible, but do the
        // pipeline on the smaller working copy for speed/memory.
        const origCanvas = document.createElement('canvas');
        origCanvas.width = img.width;
        origCanvas.height = img.height;
        const origCtx = origCanvas.getContext('2d', { willReadFrequently: true })!;
        origCtx.drawImage(img, 0, 0);
        const original = wrapCanvas(origCanvas);

        const scale = maxWidth / img.width;
        const workW = Math.round(img.width * scale);
        const workH = Math.round(img.height * scale);

        const workCanvas = document.createElement('canvas');
        workCanvas.width = workW;
        workCanvas.height = workH;
        const workCtx = workCanvas.getContext('2d', { willReadFrequently: true })!;
        workCtx.imageSmoothingEnabled = true;
        workCtx.imageSmoothingQuality = 'high';
        workCtx.drawImage(img, 0, 0, workW, workH);
        const working = wrapCanvas(workCanvas);

        resolve({ original, working, scale });
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Reload working image data after canvas modifications
 */
export function refreshImageData(imageData: AppImageData): void {
  const imgData = imageData.ctx.getImageData(0, 0, imageData.width, imageData.height);
  imageData.data.set(imgData.data);
}
