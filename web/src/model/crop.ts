import type { Crop, Rect } from './types';

export const MAX_CROP_SCALE = 8;

/** Scale at which the image exactly covers the frame. */
export function coverScale(fw: number, fh: number, iw: number, ih: number): number {
  return Math.max(fw / iw, fh / ih);
}

/** Where to draw the image, relative to the frame's top-left, in frame units. */
export function imageDrawRect(fw: number, fh: number, iw: number, ih: number, crop: Crop): Rect {
  const s = coverScale(fw, fh, iw, ih) * Math.max(1, crop.scale);
  const w = iw * s;
  const h = ih * s;
  const cx = fw / 2 + crop.offsetX * w;
  const cy = fh / 2 + crop.offsetY * h;
  return { x: cx - w / 2, y: cy - h / 2, w, h };
}

/** Keeps the crop covering the frame: zoom ≥ cover and no exposed edges. */
export function clampCrop(crop: Crop, fw: number, fh: number, iw: number, ih: number): Crop {
  const scale = Math.min(MAX_CROP_SCALE, Math.max(1, crop.scale || 1));
  const s = coverScale(fw, fh, iw, ih) * scale;
  const w = iw * s;
  const h = ih * s;
  const maxX = Math.max(0, (w - fw) / 2 / w);
  const maxY = Math.max(0, (h - fh) / 2 / h);
  const clamp = (v: number, m: number) => Math.min(m, Math.max(-m, v || 0));
  return { scale, offsetX: clamp(crop.offsetX, maxX), offsetY: clamp(crop.offsetY, maxY) };
}

/** Converts a drawn image position (frame-relative) back into a crop. */
export function cropFromDrawPosition(
  x: number,
  y: number,
  fw: number,
  fh: number,
  iw: number,
  ih: number,
  scale: number,
): Crop {
  const s = coverScale(fw, fh, iw, ih) * scale;
  const w = iw * s;
  const h = ih * s;
  return clampCrop({ scale, offsetX: (x + w / 2 - fw / 2) / w, offsetY: (y + h / 2 - fh / 2) / h }, fw, fh, iw, ih);
}

/** Zooms around a point given in frame coordinates, keeping it fixed. */
export function zoomCropAt(
  crop: Crop,
  newScale: number,
  px: number,
  py: number,
  fw: number,
  fh: number,
  iw: number,
  ih: number,
): Crop {
  const before = imageDrawRect(fw, fh, iw, ih, crop);
  const clamped = Math.min(MAX_CROP_SCALE, Math.max(1, newScale));
  const k = clamped / Math.max(1, crop.scale);
  const x = px - (px - before.x) * k;
  const y = py - (py - before.y) * k;
  return cropFromDrawPosition(x, y, fw, fh, iw, ih, clamped);
}

/**
 * Source pixels per output pixel inverted: values > 1 mean the image is
 * enlarged beyond its native resolution at export size.
 */
export function upscaleFactor(fwPx: number, fhPx: number, iw: number, ih: number, crop: Crop): number {
  return coverScale(fwPx, fhPx, iw, ih) * Math.max(1, crop.scale);
}
