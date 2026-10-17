import { describe, expect, it } from 'vitest';
import { addSlide, deleteSlide, emptyDoc, insertLayout, moveSlide } from './ops';
import { LAYOUT_PRESETS } from './layouts';
import type { Layer, ProjectDoc } from './types';

const rect = (id: string, x: number, w = 0.4): Layer => ({ id, type: 'rect', x, y: 0.1, w, h: 0.3, rotation: 0, fill: '#000', cornerRadius: 0 });

function doc3(): ProjectDoc {
  // 4:5 → slide width 0.8. a in slide 0, b in slide 1, c in slide 2, span crosses seam 0|1.
  return { ...emptyDoc('4:5', 3), layers: [rect('a', 0.2), rect('b', 1.0), rect('c', 1.8), rect('span', 0.6, 0.4)] };
}
const xs = (d: ProjectDoc) => Object.fromEntries(d.layers.map((l) => [l.id, +l.x.toFixed(6)]));

describe('slide reorder', () => {
  it('moves layers with their slide and leaves seam-spanning layers', () => {
    const { doc, stayed } = moveSlide(doc3(), 0, 2);
    // New order: old 1, old 2, old 0.
    expect(xs(doc)).toEqual({ a: 1.8, b: 0.2, c: 1.0, span: 0.6 });
    expect(stayed).toEqual(['span']);
  });

  it('adds and deletes slides, shifting later content', () => {
    const added = addSlide(doc3(), 1);
    expect(added.doc.slideCount).toBe(4);
    expect(xs(added.doc)).toEqual({ a: 0.2, b: 1.8, c: 2.6, span: 0.6 });
    expect(added.stayed).toEqual(['span']);

    const del = deleteSlide(doc3(), 1);
    expect(del.doc.slideCount).toBe(2);
    expect(del.doc.layers.map((l) => l.id)).toEqual(['a', 'c', 'span']);
    expect(xs(del.doc).c).toBeCloseTo(1.0);
    expect(del.stayed).toEqual(['span']);
  });
});

describe('layout insertion', () => {
  it('adds slides when inserted past the end', () => {
    const pano3 = LAYOUT_PRESETS.find((p) => p.key === 'pano3')!;
    const { doc, layerId } = insertLayout(emptyDoc('4:5', 2), pano3, 1);
    expect(doc.slideCount).toBe(4);
    const l = doc.layers.find((x) => x.id === layerId)!;
    expect(l.x).toBeCloseTo(0.8);
    expect(l.w).toBeCloseTo(2.4);
  });

  it('ships about 30 presets with unique keys', () => {
    expect(LAYOUT_PRESETS.length).toBeGreaterThanOrEqual(28);
    expect(new Set(LAYOUT_PRESETS.map((p) => p.key)).size).toBe(LAYOUT_PRESETS.length);
  });
});
