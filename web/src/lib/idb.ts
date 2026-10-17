// Minimal IndexedDB wrapper for unsaved drafts (crash / offline buffer).
import type { ProjectDoc } from '../model/types';

export interface Draft {
  projectId: string;
  name: string;
  doc: ProjectDoc;
  baseVersion: number;
  savedAt: number;
}

const DB = 'carousel-studio';
const STORE = 'drafts';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'projectId' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export const drafts = {
  get: (id: string) => tx<Draft | undefined>('readonly', (s) => s.get(id)).catch(() => undefined),
  put: (d: Draft) => tx('readwrite', (s) => s.put(d)).catch(() => undefined),
  delete: (id: string) => tx('readwrite', (s) => s.delete(id)).catch(() => undefined),
};
