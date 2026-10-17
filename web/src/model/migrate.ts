import { MAX_SLIDES, MIN_SLIDES, SCHEMA_VERSION } from './types';
import type { Crop, Layer, LayoutNode, ProjectDoc, Ratio } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Raw = any;

const RATIOS: Ratio[] = ['1:1', '4:5', '3:4'];

export class SchemaError extends Error {}

const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d);

function crop(c: Raw): Crop {
  return { scale: Math.max(1, num(c?.scale, 1)), offsetX: num(c?.offsetX, 0), offsetY: num(c?.offsetY, 0) };
}

function node(n: Raw, path: string): LayoutNode | null {
  if (!n || typeof n !== 'object') return null;
  const id = str(n.id, path);
  if (n.kind === 'split' && Array.isArray(n.children) && n.children.length > 0) {
    const children = n.children.map((c: Raw, i: number) => node(c, `${id}.${i}`)).filter(Boolean) as LayoutNode[];
    if (!children.length) return null;
    const ratios = Array.isArray(n.ratios) && n.ratios.length === children.length ? n.ratios.map((r: unknown) => num(r, 1)) : children.map(() => 1 / children.length);
    return { kind: 'split', id, dir: n.dir === 'col' ? 'col' : 'row', ratios, children };
  }
  return { kind: 'frame', id, imageHash: typeof n.imageHash === 'string' ? n.imageHash : null, crop: crop(n.crop) };
}

function layer(l: Raw, i: number): Layer | null {
  if (!l || typeof l !== 'object') return null;
  const base = {
    id: str(l.id, `layer-${i}`),
    x: num(l.x, 0),
    y: num(l.y, 0),
    w: Math.max(0.001, num(l.w, 0.5)),
    h: Math.max(0.001, num(l.h, 0.5)),
    rotation: num(l.rotation, 0),
  };
  switch (l.type) {
    case 'image':
      return { ...base, type: 'image', cornerRadius: num(l.cornerRadius, 0), imageHash: typeof l.imageHash === 'string' ? l.imageHash : null, crop: crop(l.crop) };
    case 'text':
      return {
        ...base,
        type: 'text',
        text: str(l.text, ''),
        fontFamily: str(l.fontFamily, 'Inter, system-ui, sans-serif'),
        fontSize: num(l.fontSize, 0.05),
        fontStyle: ['normal', 'bold', 'italic', 'bold italic'].includes(l.fontStyle) ? l.fontStyle : 'normal',
        color: str(l.color, '#111111'),
        align: ['left', 'center', 'right'].includes(l.align) ? l.align : 'left',
        lineHeight: num(l.lineHeight, 1.2),
      };
    case 'rect':
      return { ...base, type: 'rect', fill: str(l.fill ?? l.color, '#000000'), cornerRadius: num(l.cornerRadius, 0) };
    case 'layout': {
      const root = node(l.root, `${base.id}-root`);
      if (!root) return null;
      return {
        ...base,
        rotation: 0,
        type: 'layout',
        gutter: Math.min(60, Math.max(0, num(l.gutter, 0))),
        margin: Math.max(0, num(l.margin, 0)),
        cornerRadius: Math.max(0, num(l.cornerRadius, 0)),
        root,
      };
    }
  }
  return null;
}

/**
 * Upgrades a stored document to the current schema and fills defaults.
 *
 * v0 (pre-release drafts): `slides` instead of `slideCount`, `background` as a
 * colour string, rect layers with `color`, no tray.
 */
export function migrateDoc(raw: Raw): ProjectDoc {
  if (!raw || typeof raw !== 'object') throw new SchemaError('Document is not an object');
  let d: Raw = { ...raw };
  const v = num(d.schemaVersion, 0);
  if (v > SCHEMA_VERSION) throw new SchemaError(`Document was created by a newer version (schema ${v})`);
  if (v < 1) {
    d = {
      ...d,
      schemaVersion: 1,
      slideCount: d.slideCount ?? d.slides,
      background: typeof d.background === 'string' ? { color: d.background, blurImage: null } : d.background,
      tray: d.tray ?? [],
    };
    delete d.slides;
  }
  // (future: if (v < 2) { ... })
  return {
    schemaVersion: SCHEMA_VERSION,
    ratio: RATIOS.includes(d.ratio) ? d.ratio : '4:5',
    slideCount: Math.min(MAX_SLIDES, Math.max(MIN_SLIDES, Math.round(num(d.slideCount, 3)))),
    background: {
      color: str(d.background?.color, '#ffffff'),
      blurImage: typeof d.background?.blurImage === 'string' ? d.background.blurImage : null,
    },
    layers: (Array.isArray(d.layers) ? d.layers : []).map(layer).filter(Boolean) as Layer[],
    tray: Array.isArray(d.tray) ? d.tray.filter((h: unknown) => typeof h === 'string') : [],
  };
}
