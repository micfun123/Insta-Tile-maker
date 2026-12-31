import { useEffect, useState } from 'react';
import { imageUrl } from '../api/client';

const cache = new Map<string, Promise<HTMLImageElement>>();
const loaded = new Map<string, HTMLImageElement>();

export function loadImage(url: string): Promise<HTMLImageElement> {
  let p = cache.get(url);
  if (!p) {
    p = new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        loaded.set(url, img);
        resolve(img);
      };
      img.onerror = () => {
        cache.delete(url);
        reject(new Error(`Failed to load ${url}`));
      };
      img.src = url;
    });
    cache.set(url, p);
  }
  return p;
}

export const loadFull = (hash: string) => loadImage(imageUrl(hash));
export const loadThumb = (hash: string) => loadImage(imageUrl(hash, true));

/** Returns the loaded image for a URL (undefined while loading). */
export function useImageElement(url: string | null): HTMLImageElement | undefined {
  const [img, setImg] = useState<HTMLImageElement | undefined>(() => (url ? loaded.get(url) : undefined));
  useEffect(() => {
    if (!url) {
      setImg(undefined);
      return;
    }
    const hit = loaded.get(url);
    if (hit) {
      setImg(hit);
      return;
    }
    let live = true;
    loadImage(url).then(
      (i) => live && setImg(i),
      () => live && setImg(undefined),
    );
    return () => {
      live = false;
    };
  }, [url]);
  return img;
}

/** Long edge of the server's thumbnails (imaging.ThumbEdge). */
const THUMB_EDGE = 512;

/**
 * Editor image for a frame: the thumbnail while it is sharp enough (or while
 * the full image loads), the full-resolution image otherwise. drawnPx is the
 * long edge of the whole image as drawn, in device pixels, crop and zoom included.
 */
export function useFrameImage(hash: string | null, drawnPx: number): HTMLImageElement | undefined {
  const wantFull = !!hash && drawnPx > THUMB_EDGE;
  const thumb = useImageElement(hash ? imageUrl(hash, true) : null);
  const full = useImageElement(wantFull && hash ? imageUrl(hash) : null);
  return (wantFull && full) || thumb;
}

const blurCache = new WeakMap<HTMLImageElement, HTMLCanvasElement>();

/** A tiny, softened copy of an image; drawn stretched it reads as a heavy blur. */
export function blurredCanvas(img: HTMLImageElement): HTMLCanvasElement {
  const hit = blurCache.get(img);
  if (hit) return hit;
  const long = 40;
  const k = long / Math.max(img.naturalWidth, img.naturalHeight);
  const c = document.createElement('canvas');
  c.width = Math.max(2, Math.round(img.naturalWidth * k));
  c.height = Math.max(2, Math.round(img.naturalHeight * k));
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if ('filter' in ctx) ctx.filter = 'blur(1.5px)';
  ctx.drawImage(img, -2, -2, c.width + 4, c.height + 4);
  blurCache.set(img, c);
  return c;
}
