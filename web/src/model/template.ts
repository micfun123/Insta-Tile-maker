import { fillFromTray } from './frames';
import { mapFrames } from './layoutTree';
import { migrateDoc, SchemaError } from './migrate';
import type { Layer, ProjectDoc } from './types';
import { DEFAULT_CROP } from './types';

export const TEMPLATE_FILE_FORMAT = 'carousel-studio-template';
export const TEMPLATE_FILE_VERSION = 2;

/**
 * Keeps only the layout: slide count, ratio, background colour, layout trees,
 * gutters and freeform layers. Image frames become placeholders, crops reset.
 */
export function stripToTemplate(doc: ProjectDoc): ProjectDoc {
  const layers: Layer[] = doc.layers.map((l) => {
    if (l.type === 'image') return { ...l, imageHash: null, crop: { ...DEFAULT_CROP } };
    if (l.type === 'layout') return { ...l, root: mapFrames(l.root, (f) => ({ ...f, imageHash: null, crop: { ...DEFAULT_CROP } })) };
    return { ...l };
  });
  return { ...structuredClone(doc), layers: structuredClone(layers), tray: [], background: { color: doc.background.color, blurImage: null } };
}

/** Builds a project document from a template, auto-filling placeholders from the tray. */
export function applyTemplate(template: ProjectDoc, tray: string[]): ProjectDoc {
  const base = stripToTemplate(migrateDoc(template));
  return fillFromTray({ ...base, tray: [...tray] }).doc;
}

export interface TemplateFile {
  format: typeof TEMPLATE_FILE_FORMAT;
  version: number;
  name: string;
  doc: ProjectDoc;
}

export function exportTemplateFile(name: string, doc: ProjectDoc): string {
  const file: TemplateFile = { format: TEMPLATE_FILE_FORMAT, version: TEMPLATE_FILE_VERSION, name, doc: stripToTemplate(doc) };
  return JSON.stringify(file, null, 2);
}

/**
 * Parses and migrates a template file.
 *  v1: { format, version: 1, template: { name, doc } }
 *  v2: { format, version: 2, name, doc }
 */
export function migrateTemplateFile(raw: unknown): { name: string; doc: ProjectDoc } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let f = raw as any;
  if (!f || typeof f !== 'object' || f.format !== TEMPLATE_FILE_FORMAT) throw new SchemaError('Not a Carousel Studio template file');
  const v = typeof f.version === 'number' ? f.version : 0;
  if (v < 1) throw new SchemaError('Template file has no version');
  if (v > TEMPLATE_FILE_VERSION) throw new SchemaError(`Template file version ${v} is newer than this app supports`);
  if (v === 1) {
    f = { format: f.format, version: 2, name: f.template?.name, doc: f.template?.doc };
  }
  const name = typeof f.name === 'string' && f.name.trim() ? f.name.trim() : 'Imported template';
  return { name, doc: stripToTemplate(migrateDoc(f.doc)) };
}

export function parseTemplateFile(text: string) {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SchemaError('File is not valid JSON');
  }
  return migrateTemplateFile(raw);
}
