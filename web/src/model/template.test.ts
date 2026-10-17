import { describe, expect, it } from 'vitest';
import { applyTemplate, exportTemplateFile, migrateTemplateFile, parseTemplateFile, stripToTemplate } from './template';
import { allFrames, fillFromTray, readingOrder, shuffleFrames, swapFrames } from './frames';
import { migrateDoc, SchemaError } from './migrate';
import type { LayoutNode, ProjectDoc } from './types';

const crop = { scale: 2, offsetX: 0.1, offsetY: -0.1 };
const f = (id: string, imageHash: string | null = null): LayoutNode => ({ kind: 'frame', id, imageHash, crop: { ...crop } });

// 4:5, 2 slides (slide width 0.8). Slide 0: layout with big-left + 2 stacked
// on the right. Slide 1: a freeform image frame low on the slide and a text layer.
function sample(): ProjectDoc {
  return {
    schemaVersion: 1,
    ratio: '4:5',
    slideCount: 2,
    background: { color: '#123456', blurImage: 'blurhash' },
    tray: ['h1', 'h2', 'h3', 'h4', 'h5'],
    layers: [
      { id: 'img', type: 'image', x: 0.9, y: 0.5, w: 0.6, h: 0.4, rotation: 0, cornerRadius: 12, imageHash: 'h1', crop: { ...crop } },
      {
        id: 'lay',
        type: 'layout',
        x: 0,
        y: 0,
        w: 0.8,
        h: 1,
        rotation: 0,
        gutter: 0,
        margin: 0,
        cornerRadius: 0,
        root: { kind: 'split', id: 'r', dir: 'row', ratios: [0.5, 0.5], children: [f('left', 'h2'), { kind: 'split', id: 'c', dir: 'col', ratios: [0.5, 0.5], children: [f('rt'), f('rb')] }] },
      },
      { id: 'txt', type: 'text', x: 0.9, y: 0.1, w: 0.6, h: 0.1, rotation: 0, text: 'Hi', fontFamily: 'Georgia', fontSize: 0.05, fontStyle: 'bold', color: '#fff', align: 'left', lineHeight: 1.2 },
    ],
  };
}

describe('template stripping', () => {
  it('keeps layout, drops images, crops, tray and blur background', () => {
    const t = stripToTemplate(sample());
    expect(t.slideCount).toBe(2);
    expect(t.ratio).toBe('4:5');
    expect(t.tray).toEqual([]);
    expect(t.background).toEqual({ color: '#123456', blurImage: null });
    for (const fr of allFrames(t)) {
      expect(fr.imageHash).toBeNull();
      expect(fr.crop).toEqual({ scale: 1, offsetX: 0, offsetY: 0 });
    }
    const img = t.layers.find((l) => l.id === 'img');
    expect(img).toMatchObject({ type: 'image', cornerRadius: 12, x: 0.9 });
    expect(t.layers.find((l) => l.id === 'txt')).toMatchObject({ text: 'Hi' });
    // The original is untouched.
    expect(sample().layers[0]).toMatchObject({ imageHash: 'h1' });
  });

  it('round-trips through the template file format', () => {
    const json = exportTemplateFile('Mine', sample());
    const parsed = parseTemplateFile(json);
    expect(parsed.name).toBe('Mine');
    expect(parsed.doc).toEqual(stripToTemplate(sample()));
  });
});

describe('auto-fill ordering', () => {
  it('orders frames slide by slide, top to bottom, left to right', () => {
    const order = readingOrder(stripToTemplate(sample())).map((x) => x.ref.nodeId ?? x.ref.layerId);
    expect(order).toEqual(['left', 'rt', 'rb', 'img']);
  });

  it('fills only empty frames with unused tray photos', () => {
    const { doc, filled } = fillFromTray(sample());
    expect(filled).toBe(2);
    const byId = Object.fromEntries(allFrames(doc).map((x) => [x.ref.nodeId ?? x.ref.layerId, x.imageHash]));
    // h1 and h2 are already placed, so rt/rb get h3/h4.
    expect(byId).toEqual({ img: 'h1', left: 'h2', rt: 'h3', rb: 'h4' });
  });

  it('applying a template fills placeholders in reading order', () => {
    const tpl = stripToTemplate(sample());
    const doc = applyTemplate(tpl, ['a', 'b', 'c']);
    const byId = Object.fromEntries(allFrames(doc).map((x) => [x.ref.nodeId ?? x.ref.layerId, x.imageHash]));
    expect(byId).toEqual({ left: 'a', rt: 'b', rb: 'c', img: null });
    expect(doc.tray).toEqual(['a', 'b', 'c']);
  });

  it('swaps images between frames and resets crops', () => {
    const doc = swapFrames(sample(), { layerId: 'img' }, { layerId: 'lay', nodeId: 'left' });
    const frames = Object.fromEntries(allFrames(doc).map((x) => [x.ref.nodeId ?? x.ref.layerId, x]));
    expect(frames.img.imageHash).toBe('h2');
    expect(frames.left.imageHash).toBe('h1');
    expect(frames.img.crop).toEqual({ scale: 1, offsetX: 0, offsetY: 0 });
    expect(frames.left.crop).toEqual({ scale: 1, offsetX: 0, offsetY: 0 });
  });

  it('shuffles photos among filled frames', () => {
    const full = fillFromTray(sample()).doc;
    const before = readingOrder(full).map((x) => x.imageHash);
    let i = 0;
    const seq = [0.1, 0.9, 0.5, 0.3];
    const after = readingOrder(shuffleFrames(full, () => seq[i++ % seq.length])).map((x) => x.imageHash);
    expect(after).not.toEqual(before);
    expect([...after].sort()).toEqual([...before].sort());
  });
});

describe('schema migration', () => {
  it('upgrades v0 documents', () => {
    const doc = migrateDoc({
      ratio: '1:1',
      slides: 4,
      background: '#ff0000',
      layers: [
        { id: 'r', type: 'rect', x: 0, y: 0, w: 1, h: 1, color: '#00ff00' },
        { id: 'bogus', type: 'sticker' },
      ],
    });
    expect(doc.schemaVersion).toBe(1);
    expect(doc.slideCount).toBe(4);
    expect(doc.background).toEqual({ color: '#ff0000', blurImage: null });
    expect(doc.tray).toEqual([]);
    expect(doc.layers).toEqual([{ id: 'r', type: 'rect', x: 0, y: 0, w: 1, h: 1, rotation: 0, fill: '#00ff00', cornerRadius: 0 }]);
  });

  it('clamps out-of-range values and keeps current docs intact', () => {
    expect(migrateDoc({ schemaVersion: 1, ratio: '16:9', slideCount: 99 })).toMatchObject({ ratio: '4:5', slideCount: 20 });
    expect(migrateDoc(sample())).toEqual(sample());
  });

  it('rejects documents from a newer version', () => {
    expect(() => migrateDoc({ schemaVersion: 99 })).toThrow(SchemaError);
  });

  it('migrates v1 template files to v2', () => {
    const v1 = { format: 'carousel-studio-template', version: 1, template: { name: 'Old', doc: { slides: 2, ratio: '4:5', background: '#000', layers: [] } } };
    const { name, doc } = migrateTemplateFile(v1);
    expect(name).toBe('Old');
    expect(doc).toMatchObject({ slideCount: 2, background: { color: '#000', blurImage: null } });
  });

  it('rejects foreign or future template files', () => {
    expect(() => migrateTemplateFile({ format: 'other', version: 1 })).toThrow(SchemaError);
    expect(() => migrateTemplateFile({ format: 'carousel-studio-template', version: 3, doc: {} })).toThrow(/newer/);
    expect(() => parseTemplateFile('{nope')).toThrow(/JSON/);
  });
});
