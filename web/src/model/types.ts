// Project document schema. Shared with the Go server's built-in template seeds
// (server/internal/app/seed.go). All geometry is in "units" where 1 unit equals
// the slide height; a slide is `slideAspect(ratio)` units wide and slides sit
// edge to edge on one strip, so slide i spans x ∈ [i·aspect, (i+1)·aspect].

export type Ratio = '1:1' | '4:5' | '3:4';

export interface Crop {
  /** Zoom relative to "cover" (1 = cover, never less). */
  scale: number;
  /** Image-centre offset from frame centre, as a fraction of drawn image size. */
  offsetX: number;
  offsetY: number;
}

export interface Background {
  color: string;
  /** When set, the background (and layout gutters) show this photo blurred. */
  blurImage: string | null;
}

interface LayerBase {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Degrees, around the layer's top-left corner (Konva convention). */
  rotation: number;
}

export interface ImageLayer extends LayerBase {
  type: 'image';
  /** Pixels at export scale. */
  cornerRadius: number;
  /** null = empty placeholder frame. */
  imageHash: string | null;
  crop: Crop;
}

export type FontStyle = 'normal' | 'bold' | 'italic' | 'bold italic';

export interface TextLayer extends LayerBase {
  type: 'text';
  text: string;
  fontFamily: string;
  /** Units (fraction of slide height). */
  fontSize: number;
  fontStyle: FontStyle;
  color: string;
  align: 'left' | 'center' | 'right';
  lineHeight: number;
}

export interface RectLayer extends LayerBase {
  type: 'rect';
  fill: string;
  cornerRadius: number;
}

export interface FrameNode {
  kind: 'frame';
  id: string;
  imageHash: string | null;
  crop: Crop;
}

export interface SplitNode {
  kind: 'split';
  id: string;
  /** row = children side by side (vertical dividers); col = stacked. */
  dir: 'row' | 'col';
  ratios: number[];
  children: LayoutNode[];
}

export type LayoutNode = FrameNode | SplitNode;

export interface LayoutLayer extends LayerBase {
  type: 'layout';
  /** Pixels at export scale (0–60). */
  gutter: number;
  margin: number;
  cornerRadius: number;
  root: LayoutNode;
}

export type Layer = ImageLayer | TextLayer | RectLayer | LayoutLayer;

export const SCHEMA_VERSION = 1;

export interface ProjectDoc {
  schemaVersion: number;
  ratio: Ratio;
  slideCount: number;
  background: Background;
  /** Bottom to top. */
  layers: Layer[];
  /** Image hashes available in this project's photo tray. */
  tray: string[];
}

/** Addresses an image-bearing frame: a freeform image layer or a layout cell. */
export interface FrameRef {
  layerId: string;
  nodeId?: string;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ImageMeta {
  hash: string;
  width: number;
  height: number;
}

export const MIN_SLIDES = 1;
export const MAX_SLIDES = 20;
export const DEFAULT_CROP: Crop = { scale: 1, offsetX: 0, offsetY: 0 };
