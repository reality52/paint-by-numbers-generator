// ─── Color Conversion & Distance Utilities ──────────────────────────
import type { RGB, LAB } from './types';
import { LAB_EPSILON, LAB_KAPPA } from './types';

/**
 * Convert sRGB (0–255) → linear RGB (0–1)
 */
function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/**
 * Convert linear RGB (0–1) → XYZ (D65 illuminant)
 */
function linearToXyz(r: number, g: number, b: number): [number, number, number] {
  return [
    0.4124564 * r + 0.3575761 * g + 0.1804375 * b,
    0.2126729 * r + 0.7151522 * g + 0.0721750 * b,
    0.0193339 * r + 0.1191920 * g + 0.9503041 * b,
  ];
}

/**
 * Convert XYZ → CIELAB
 */
function xyzToLab(x: number, y: number, z: number): LAB {
  // D65 reference white
  const xn = 0.95047;
  const yn = 1.0;
  const zn = 1.08883;

  const fx = x / xn > LAB_EPSILON ? Math.cbrt(x / xn) : (LAB_KAPPA * x / xn + 16) / 116;
  const fy = y / yn > LAB_EPSILON ? Math.cbrt(y / yn) : (LAB_KAPPA * y / yn + 16) / 116;
  const fz = z / zn > LAB_EPSILON ? Math.cbrt(z / zn) : (LAB_KAPPA * z / zn + 16) / 116;

  return {
    l: 116 * fy - 16,
    a: 500 * (fx - fy),
    b: 200 * (fy - fz),
  };
}

/**
 * sRGB (0–255) → CIELAB
 */
export function rgbToLab(rgb: RGB): LAB {
  const lr = srgbToLinear(rgb.r);
  const lg = srgbToLinear(rgb.g);
  const lb = srgbToLinear(rgb.b);
  const [x, y, z] = linearToXyz(lr, lg, lb);
  return xyzToLab(x, y, z);
}

/**
 * CIELAB → sRGB (0–255, clamped)
 */
export function labToRgb(lab: LAB): RGB {
  const fy = (lab.l + 16) / 116;
  const fx = lab.a / 500 + fy;
  const fz = fy - lab.b / 200;

  const xn = 0.95047;
  const yn = 1.0;
  const zn = 1.08883;

  const x = (fx ** 3 > LAB_EPSILON ? fx ** 3 : (116 * fx - 16) / LAB_KAPPA) * xn;
  const y = (lab.l > LAB_EPSILON * LAB_KAPPA ? ((lab.l + 16) / 116) ** 3 : lab.l / LAB_KAPPA) * yn;
  const z = (fz ** 3 > LAB_EPSILON ? fz ** 3 : (116 * fz - 16) / LAB_KAPPA) * zn;

  // XYZ → linear RGB
  let r = 3.2404542 * x - 1.5371385 * y - 0.4985314 * z;
  let g = -0.9692660 * x + 1.8760108 * y + 0.0415560 * z;
  let b = 0.0556434 * x - 0.2040259 * y + 1.0572252 * z;

  // Linear → sRGB
  const toSrgb = (v: number) => {
    v = Math.max(0, Math.min(1, v));
    return v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  };

  return {
    r: Math.round(toSrgb(r) * 255),
    g: Math.round(toSrgb(g) * 255),
    b: Math.round(toSrgb(b) * 255),
  };
}

/**
 * Euclidean distance in CIELAB
 */
export function labDistance(a: LAB, b: LAB): number {
  const dl = a.l - b.l;
  const da = a.a - b.a;
  const db = a.b - b.b;
  return Math.sqrt(dl * dl + da * da + db * db);
}

/**
 * Euclidean distance between two RGB colors (simple, fast)
 */
export function rgbDistanceSq(a: RGB, b: RGB): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return dr * dr + dg * dg + db * db;
}

/**
 * RGB → hex string
 */
export function rgbToHex(rgb: RGB): string {
  return '#' + [rgb.r, rgb.g, rgb.b].map(c => c.toString(16).padStart(2, '0')).join('');
}

/**
 * Parse hex string → RGB
 */
export function hexToRgb(hex: string): RGB {
  const m = hex.replace('#', '').match(/.{2}/g)!;
  return { r: parseInt(m[0], 16), g: parseInt(m[1], 16), b: parseInt(m[2], 16) };
}

/**
 * Get perceived brightness (0–1) for choosing text color
 */
export function luminance(rgb: RGB): number {
  return (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;
}

/**
 * Build a full LAB lookup table for all pixels in an image.
 * Returns a Float32Array of [L, a, b, L, a, b, ...] (3 floats per pixel)
 */
export function buildLabBuffer(data: Uint8ClampedArray, pixelCount: number): Float32Array {
  const lab = new Float32Array(pixelCount * 3);
  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 4;
    const rgb: RGB = { r: data[offset], g: data[offset + 1], b: data[offset + 2] };
    const l = rgbToLab(rgb);
    lab[i * 3] = l.l;
    lab[i * 3 + 1] = l.a;
    lab[i * 3 + 2] = l.b;
  }
  return lab;
}

/**
 * Get LAB color at pixel index from buffer
 */
export function getLab(labBuffer: Float32Array, index: number): LAB {
  const o = index * 3;
  return { l: labBuffer[o], a: labBuffer[o + 1], b: labBuffer[o + 2] };
}

/**
 * Get RGB color at pixel index from image data
 */
export function getRgb(data: Uint8ClampedArray, index: number): RGB {
  const o = index * 4;
  return { r: data[o], g: data[o + 1], b: data[o + 2] };
}

/**
 * Set RGB color at pixel index in image data
 */
export function setRgb(data: Uint8ClampedArray, index: number, rgb: RGB): void {
  const o = index * 4;
  data[o] = rgb.r;
  data[o + 1] = rgb.g;
  data[o + 2] = rgb.b;
  data[o + 3] = 255;
}

/**
 * 15 most distinguishable colors for region numbering
 */
export const NUMBER_PALETTE: RGB[] = [
  { r: 230, g: 25, b: 75 },    // 1  Red
  { r: 0, g: 130, b: 200 },    // 2  Blue
  { r: 255, g: 225, b: 25 },   // 3  Yellow
  { r: 60, g: 180, b: 75 },    // 4  Green
  { r: 245, g: 130, b: 48 },   // 5  Orange
  { r: 145, g: 30, b: 180 },   // 6  Purple
  { r: 70, g: 240, b: 240 },   // 7  Cyan
  { r: 240, g: 50, b: 230 },   // 8  Magenta
  { r: 0, g: 128, b: 128 },    // 9  Teal
  { r: 170, g: 110, b: 40 },   // 10 Brown
  { r: 128, g: 0, b: 0 },      // 11 Maroon
  { r: 0, g: 0, b: 128 },      // 12 Navy
  { r: 100, g: 100, b: 100 },  // 13 Gray
  { r: 210, g: 245, b: 60 },   // 14 Lime
  { r: 250, g: 190, b: 212 },  // 15 Pink
];
