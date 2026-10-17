import { describe, expect, it } from 'vitest';
import { layerBounds, rectToPx, rectToUnits, sliceRect, slideAspect, slideAt, spansSeam, stripWidth, toPx, toUnits, unitPx } from './geometry';

describe('normalized ↔ pixel conversion', () => {
  it('uses slide height as the unit', () => {
    expect(unitPx('4:5')).toBe(1350);
    expect(slideAspect('4:5')).toBeCloseTo(0.8);
    expect(slideAspect('3:4')).toBeCloseTo(0.75);
    expect(toPx(0.8, 1350)).toBeCloseTo(1080);
    expect(toUnits(1080, 1350)).toBeCloseTo(0.8);
    expect(stripWidth({ ratio: '4:5', slideCount: 3 }) * 1350).toBeCloseTo(3240);
  });

  it('round-trips rects with an offset', () => {
    const r = { x: 1.234, y: 0.1, w: 0.5, h: 0.75 };
    const px = rectToPx(r, 600, 24, 10);
    expect(px).toEqual({ x: 1.234 * 600 + 24, y: 70, w: 300, h: 450 });
    const back = rectToUnits(px, 600, 24, 10);
    expect(back.x).toBeCloseTo(r.x);
    expect(back.y).toBeCloseTo(r.y);
    expect(back.w).toBeCloseTo(r.w);
    expect(back.h).toBeCloseTo(r.h);
  });
});

describe('slide slicing', () => {
  it('splits a seam-spanning rect into per-slide parts', () => {
    // 4:5, slide width 0.8. Rect from 0.6 to 1.8 touches slides 0, 1 and 2.
    const slices = sliceRect({ x: 0.6, y: 0.2, w: 1.2, h: 0.5 }, '4:5', 3);
    expect(slices.map((s) => s.slide)).toEqual([0, 1, 2]);
    expect(slices[0].rect.x).toBeCloseTo(0.6);
    expect(slices[0].rect.w).toBeCloseTo(0.2);
    expect(slices[1].local.x).toBeCloseTo(0);
    expect(slices[1].local.w).toBeCloseTo(0.8);
    expect(slices[2].local.w).toBeCloseTo(0.2);
    expect(slices.reduce((a, s) => a + s.rect.w, 0)).toBeCloseTo(1.2);
  });

  it('ignores slides only touched at an edge and clips to the strip', () => {
    expect(sliceRect({ x: 0, y: 0, w: 0.8, h: 1 }, '4:5', 3).map((s) => s.slide)).toEqual([0]);
    expect(sliceRect({ x: 2.2, y: 0, w: 1, h: 1 }, '4:5', 3).map((s) => s.slide)).toEqual([2]);
    expect(sliceRect({ x: 5, y: 0, w: 1, h: 1 }, '4:5', 3)).toEqual([]);
  });

  it('detects seams and slide membership', () => {
    expect(spansSeam({ x: 0.1, y: 0, w: 0.6, h: 1 }, '4:5')).toBe(false);
    expect(spansSeam({ x: 0, y: 0, w: 0.8, h: 1 }, '4:5')).toBe(false);
    expect(spansSeam({ x: 0.7, y: 0, w: 0.2, h: 1 }, '4:5')).toBe(true);
    expect(slideAt(0.81, '4:5', 3)).toBe(1);
    expect(slideAt(99, '4:5', 3)).toBe(2);
    expect(slideAt(-1, '4:5', 3)).toBe(0);
  });

  it('computes rotated bounds around the top-left corner', () => {
    const b = layerBounds({ x: 1, y: 0, w: 0.4, h: 0.2, rotation: 90 });
    expect(b.x).toBeCloseTo(0.8);
    expect(b.y).toBeCloseTo(0);
    expect(b.w).toBeCloseTo(0.2);
    expect(b.h).toBeCloseTo(0.4);
  });
});
