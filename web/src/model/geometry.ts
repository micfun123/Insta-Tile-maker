import type { Layer, ProjectDoc, Ratio, Rect } from './types';

export const RATIO_SIZES: Record<Ratio, { w: number; h: number }> = {
  '1:1': { w: 1080, h: 1080 },
  '4:5': { w: 1080, h: 1350 },
  '3:4': { w: 1080, h: 1440 },
};

/** Slide width in units (slide height = 1). */
export function slideAspect(ratio: Ratio): number {
  const s = RATIO_SIZES[ratio];
  return s.w / s.h;
}

export function exportSize(ratio: Ratio) {
  return RATIO_SIZES[ratio];
}

/** Pixel height of one unit at export scale. */
export function unitPx(ratio: Ratio): number {
  return RATIO_SIZES[ratio].h;
}

export function stripWidth(doc: Pick<ProjectDoc, 'ratio' | 'slideCount'>): number {
  return doc.slideCount * slideAspect(doc.ratio);
}

export const toPx = (u: number, scale: number) => u * scale;
export const toUnits = (px: number, scale: number) => px / scale;

export function rectToPx(r: Rect, scale: number, offsetX = 0, offsetY = 0): Rect {
  return { x: r.x * scale + offsetX, y: r.y * scale + offsetY, w: r.w * scale, h: r.h * scale };
}

export function rectToUnits(r: Rect, scale: number, offsetX = 0, offsetY = 0): Rect {
  return { x: (r.x - offsetX) / scale, y: (r.y - offsetY) / scale, w: r.w / scale, h: r.h / scale };
}

export function slideRect(i: number, ratio: Ratio): Rect {
  const a = slideAspect(ratio);
  return { x: i * a, y: 0, w: a, h: 1 };
}

const EPS = 1e-9;

export function intersect(a: Rect, b: Rect): Rect | null {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  if (x2 - x1 <= EPS || y2 - y1 <= EPS) return null;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export interface SlideSlice {
  slide: number;
  /** Intersection in strip units. */
  rect: Rect;
  /** Intersection relative to the slide's top-left, in units. */
  local: Rect;
}

/** Which slides a rect touches, and the part of it inside each. */
export function sliceRect(r: Rect, ratio: Ratio, slideCount: number): SlideSlice[] {
  const a = slideAspect(ratio);
  const out: SlideSlice[] = [];
  const first = Math.max(0, Math.floor(r.x / a));
  const last = Math.min(slideCount - 1, Math.floor((r.x + r.w - EPS) / a));
  for (let i = first; i <= last; i++) {
    const s = slideRect(i, ratio);
    const hit = intersect(r, s);
    if (hit) out.push({ slide: i, rect: hit, local: { ...hit, x: hit.x - s.x } });
  }
  return out;
}

export function slideAt(x: number, ratio: Ratio, slideCount: number): number {
  const i = Math.floor(x / slideAspect(ratio));
  return Math.min(slideCount - 1, Math.max(0, i));
}

/** Axis-aligned bounds of a layer, accounting for rotation about its top-left corner. */
export function layerBounds(l: Pick<Layer, 'x' | 'y' | 'w' | 'h' | 'rotation'>): Rect {
  if (!l.rotation) return { x: l.x, y: l.y, w: l.w, h: l.h };
  const t = (l.rotation * Math.PI) / 180;
  const c = Math.cos(t);
  const s = Math.sin(t);
  const pts = [
    [0, 0],
    [l.w, 0],
    [0, l.h],
    [l.w, l.h],
  ].map(([px, py]) => [l.x + px * c - py * s, l.y + px * s + py * c]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

export function rectCenter(r: Rect) {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

/** True if the rect crosses at least one seam between slides. */
export function spansSeam(r: Rect, ratio: Ratio): boolean {
  const a = slideAspect(ratio);
  const tol = 1e-6;
  return Math.floor((r.x + tol) / a) !== Math.floor((r.x + r.w - tol) / a);
}

export function containsPoint(r: Rect, x: number, y: number): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}

/** Point in a layer's local (unrotated) coordinates. */
export function toLayerLocal(l: Pick<Layer, 'x' | 'y' | 'rotation'>, x: number, y: number) {
  const t = (-l.rotation * Math.PI) / 180;
  const dx = x - l.x;
  const dy = y - l.y;
  return { x: dx * Math.cos(t) - dy * Math.sin(t), y: dx * Math.sin(t) + dy * Math.cos(t) };
}
