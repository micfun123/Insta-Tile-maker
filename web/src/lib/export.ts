import Konva from 'konva';
import JSZip from 'jszip';
import { upscaleFactor } from '../model/crop';
import { exportSize, slideAspect, unitPx } from '../model/geometry';
import { allFrames, usedHashes } from '../model/frames';
import type { FrameRef, ImageMeta, ProjectDoc } from '../model/types';
import { blurredCanvas, loadFull, loadThumb } from './imageCache';
import { buildScene } from './scene';

export const JPEG_QUALITY = 0.92;
export const UPSCALE_LIMIT = 1.2;

export interface UpscaleWarning {
  ref: FrameRef;
  factor: number;
}

/** Frames whose image would be enlarged more than 1.2× at export size. */
export function upscaleWarnings(doc: ProjectDoc, meta: Map<string, ImageMeta>): UpscaleWarning[] {
  const u = unitPx(doc.ratio);
  const out: UpscaleWarning[] = [];
  for (const f of allFrames(doc)) {
    if (!f.imageHash) continue;
    const m = meta.get(f.imageHash);
    if (!m) continue;
    const factor = upscaleFactor(f.w * u, f.h * u, m.width, m.height, f.crop);
    if (factor > UPSCALE_LIMIT) out.push({ ref: f.ref, factor });
  }
  return out;
}

type Img = HTMLImageElement;

async function loadAll(doc: ProjectDoc, full: boolean, onProgress?: (done: number, total: number) => void) {
  const hashes = [...usedHashes(doc)];
  const images = new Map<string, Img>();
  let done = 0;
  await Promise.all(
    hashes.map(async (h) => {
      try {
        images.set(h, await (full ? loadFull(h) : loadThumb(h)));
      } finally {
        onProgress?.(++done, hashes.length);
      }
    }),
  );
  return images;
}

/** Temporarily forces Konva to allocate 1:1 canvases (no devicePixelRatio blow-up). */
async function withPixelRatio<T>(fn: () => Promise<T> | T): Promise<T> {
  const prev = Konva.pixelRatio;
  Konva.pixelRatio = 1;
  try {
    return await fn();
  } finally {
    Konva.pixelRatio = prev;
  }
}

/**
 * Renders each slide on its own canvas at `slideHeightPx` (export size by
 * default). Never renders the whole strip as one canvas: iOS caps canvas area.
 */
export async function renderSlides(
  doc: ProjectDoc,
  meta: Map<string, ImageMeta>,
  opts: { slideHeightPx?: number; full?: boolean; placeholders?: boolean; onProgress?: (p: number) => void } = {},
): Promise<HTMLCanvasElement[]> {
  const H = opts.slideHeightPx ?? exportSize(doc.ratio).h;
  const W = Math.round(slideAspect(doc.ratio) * H);
  const images = await loadAll(doc, opts.full ?? true, (d, t) => opts.onProgress?.((d / Math.max(1, t)) * 0.5));
  return withPixelRatio(async () => {
    const blurImg = doc.background.blurImage ? images.get(doc.background.blurImage) : undefined;
    const scene = buildScene(doc, { scale: H, images, meta, blur: blurImg ? blurredCanvas(blurImg) : undefined, placeholders: opts.placeholders });
    const out: HTMLCanvasElement[] = [];
    for (let i = 0; i < doc.slideCount; i++) {
      out.push(scene.toCanvas({ x: Math.round(i * slideAspect(doc.ratio) * H), y: 0, width: W, height: H, pixelRatio: 1 }));
      opts.onProgress?.(0.5 + ((i + 1) / doc.slideCount) * 0.5);
      await new Promise((r) => setTimeout(r)); // keep the UI responsive
    }
    scene.destroy();
    return out;
  });
}

export function canvasToJpeg(c: HTMLCanvasElement, quality = JPEG_QUALITY): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('JPEG encoding failed'))), 'image/jpeg', quality));
}

export const slideFileName = (i: number) => `${String(i + 1).padStart(2, '0')}.jpg`;

export async function exportFiles(canvases: HTMLCanvasElement[]): Promise<File[]> {
  const files: File[] = [];
  for (let i = 0; i < canvases.length; i++) {
    const blob = await canvasToJpeg(canvases[i]);
    files.push(new File([blob], slideFileName(i), { type: 'image/jpeg' }));
  }
  return files;
}

export async function zipFiles(files: File[]): Promise<Blob> {
  const zip = new JSZip();
  for (const f of files) zip.file(f.name, f);
  return zip.generateAsync({ type: 'blob', compression: 'STORE' });
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function canShareFiles(files: File[]): boolean {
  return typeof navigator.canShare === 'function' && navigator.canShare({ files });
}

/** Small PNG of the whole strip with placeholders, for template thumbnails. */
export async function stripThumbnail(doc: ProjectDoc, meta: Map<string, ImageMeta>, height = 160): Promise<string> {
  const images = await loadAll(doc, false).catch(() => new Map<string, Img>());
  return withPixelRatio(() => {
    const maxW = 1600;
    const w0 = doc.slideCount * slideAspect(doc.ratio) * height;
    const h = w0 > maxW ? (height * maxW) / w0 : height;
    const scene = buildScene(doc, { scale: h, images, meta, placeholders: true, seams: true });
    const url = scene.toDataURL({ x: 0, y: 0, width: Math.round(doc.slideCount * slideAspect(doc.ratio) * h), height: Math.round(h), pixelRatio: 1, mimeType: 'image/png' });
    scene.destroy();
    return url;
  });
}
