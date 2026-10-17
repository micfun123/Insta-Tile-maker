// Imperative Konva scene builder used for export, preview and thumbnails.
// The interactive editor (components/StripCanvas.tsx) renders the same
// geometry with react-konva using the shared helpers below.
import Konva from 'konva';
import { imageDrawRect } from '../model/crop';
import { slideAspect, stripWidth, unitPx } from '../model/geometry';
import { computeLayout } from '../model/layoutTree';
import type { Crop, ImageMeta, ProjectDoc, Rect, TextLayer } from '../model/types';

export function textProps(l: TextLayer, scale: number) {
  return {
    x: l.x * scale,
    y: l.y * scale,
    width: l.w * scale,
    rotation: l.rotation,
    text: l.text,
    fontFamily: l.fontFamily,
    fontSize: l.fontSize * scale,
    fontStyle: l.fontStyle,
    fill: l.color,
    align: l.align,
    lineHeight: l.lineHeight,
    wrap: 'word' as const,
  };
}

/** px radius at the given scale from an export-px corner radius. */
export function radiusPx(radius: number, scale: number, ratio: ProjectDoc['ratio']): number {
  return (radius / unitPx(ratio)) * scale;
}

/** Image placement within a frame of size fw×fh (px). */
export function framedImageRect(fw: number, fh: number, meta: ImageMeta | undefined, img: { width: number; height: number } | undefined, crop: Crop): Rect | null {
  const iw = meta?.width ?? img?.width;
  const ih = meta?.height ?? img?.height;
  if (!iw || !ih) return null;
  return imageDrawRect(fw, fh, iw, ih, crop);
}

/**
 * Source-pixel crop rectangle for drawing an image into a w×h frame. Using
 * Konva.Image's crop keeps the node exactly frame-sized (no overflow), which
 * keeps bounds and Transformer boxes correct.
 */
export function sourceCrop(w: number, h: number, img: { width: number; height: number }, meta: ImageMeta | undefined, crop: Crop) {
  const r = framedImageRect(w, h, meta, img, crop);
  if (!r || !img.width || r.w <= 0) return null;
  const k = img.width / r.w;
  return { x: -r.x * k, y: -r.y * k, width: w * k, height: h * k };
}

export interface SceneOptions {
  /** px per unit. */
  scale: number;
  images: Map<string, CanvasImageSource & { width: number; height: number }>;
  meta: Map<string, ImageMeta>;
  /** Blurred background source (already softened). */
  blur?: CanvasImageSource & { width: number; height: number };
  /** Draw empty frames as grey placeholders (thumbnails, previews). */
  placeholders?: boolean;
  /** Draw thin seam lines (thumbnails). */
  seams?: boolean;
}

function coverRect(sw: number, sh: number, w: number, h: number): Rect {
  const s = Math.max(w / sw, h / sh);
  return { x: (w - sw * s) / 2, y: (h - sh * s) / 2, w: sw * s, h: sh * s };
}

function frameGroup(x: number, y: number, w: number, h: number, rotation: number, radius: number, hash: string | null, crop: Crop, o: SceneOptions) {
  const g = new Konva.Group({ x, y, rotation });
  const img = hash ? o.images.get(hash) : undefined;
  const src = hash && img ? sourceCrop(w, h, img, o.meta.get(hash), crop) : null;
  if (img && src) {
    g.add(new Konva.Image({ image: img as CanvasImageSource as HTMLImageElement, width: w, height: h, crop: src, cornerRadius: radius }));
  } else if (o.placeholders) {
    g.add(new Konva.Rect({ width: w, height: h, fill: '#d9d6d0', cornerRadius: radius }));
    const s = Math.min(w, h) * 0.18;
    g.add(new Konva.Rect({ x: w / 2 - s / 2, y: h / 2 - s / 2, width: s, height: s, stroke: '#9e9a92', strokeWidth: Math.max(1, s / 10), cornerRadius: s / 6 }));
  }
  return g;
}

/** Builds the whole strip at `scale` px per unit; origin = strip top-left. */
export function buildScene(doc: ProjectDoc, o: SceneOptions): Konva.Group {
  const s = o.scale;
  const W = stripWidth(doc) * s;
  const root = new Konva.Group();
  root.add(new Konva.Rect({ width: W, height: s, fill: doc.background.color }));
  if (doc.background.blurImage && o.blur) {
    const r = coverRect(o.blur.width, o.blur.height, W, s);
    root.add(new Konva.Image({ image: o.blur as HTMLCanvasElement, x: r.x, y: r.y, width: r.w, height: r.h }));
  }
  const u = unitPx(doc.ratio);
  for (const l of doc.layers) {
    switch (l.type) {
      case 'rect':
        root.add(new Konva.Rect({ x: l.x * s, y: l.y * s, width: l.w * s, height: l.h * s, rotation: l.rotation, fill: l.fill, cornerRadius: radiusPx(l.cornerRadius, s, doc.ratio) }));
        break;
      case 'text':
        root.add(new Konva.Text(textProps(l, s)));
        break;
      case 'image':
        root.add(frameGroup(l.x * s, l.y * s, l.w * s, l.h * s, l.rotation, radiusPx(l.cornerRadius, s, doc.ratio), l.imageHash, l.crop, o));
        break;
      case 'layout':
        for (const f of computeLayout(l, u).frames) {
          root.add(frameGroup(f.rect.x * s, f.rect.y * s, f.rect.w * s, f.rect.h * s, 0, radiusPx(l.cornerRadius, s, doc.ratio), f.node.imageHash, f.node.crop, o));
        }
        break;
    }
  }
  if (o.seams) {
    const a = slideAspect(doc.ratio) * s;
    for (let i = 1; i < doc.slideCount; i++) {
      root.add(new Konva.Line({ points: [i * a, 0, i * a, s], stroke: 'rgba(0,0,0,0.35)', strokeWidth: 1, dash: [4, 3] }));
    }
  }
  return root;
}
