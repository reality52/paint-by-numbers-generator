// ─── Image Loader ───────────────────────────────────────────────────
import type { ProcessedImage, ImageData as AppImageData } from './types';
import { MAX_WORKING_SIZE } from './types';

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
 * Down-scales to MAX_WORKING_SIZE for processing while keeping original for export.
 */
export async function loadImage(file: File): Promise<ProcessedImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Не удалось прочитать файл'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Не удалось декодировать изображение'));
      img.onload = () => {
        // Original
        const origCanvas = document.createElement('canvas');
        origCanvas.width = img.width;
        origCanvas.height = img.height;
        const origCtx = origCanvas.getContext('2d', { willReadFrequently: true })!;
        origCtx.drawImage(img, 0, 0);
        const original = wrapCanvas(origCanvas);

        // Working copy (downscaled if needed)
        const maxDim = Math.max(img.width, img.height);
        const scale = maxDim > MAX_WORKING_SIZE ? MAX_WORKING_SIZE / maxDim : 1;

        const workW = Math.round(img.width * scale);
        const workH = Math.round(img.height * scale);

        const workCanvas = document.createElement('canvas');
        workCanvas.width = workW;
        workCanvas.height = workH;
        const workCtx = workCanvas.getContext('2d', { willReadFrequently: true })!;
        // High quality downscale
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
