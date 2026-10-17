import { create } from 'zustand';
import { api, ApiError, type ImageInfo, type Me } from '../api/client';
import type { ImageMeta } from '../model/types';

interface SessionState {
  me: Me | null;
  status: 'loading' | 'signedIn' | 'signedOut' | 'error';
  refresh: () => Promise<void>;
  setGPhotos: (s: Me['gphotos']) => void;
}

export const useSession = create<SessionState>((set, get) => ({
  me: null,
  status: 'loading',
  refresh: async () => {
    try {
      set({ me: await api.me(), status: 'signedIn' });
    } catch (e) {
      set({ me: null, status: e instanceof ApiError && e.status === 401 ? 'signedOut' : 'error' });
    }
  },
  setGPhotos: (s) => {
    const me = get().me;
    if (me) set({ me: { ...me, gphotos: s } });
  },
}));

interface ImagesState {
  byHash: Map<string, ImageInfo>;
  loaded: boolean;
  load: () => Promise<void>;
  add: (i: ImageInfo) => void;
  remove: (hash: string) => void;
}

export const useImages = create<ImagesState>((set, get) => ({
  byHash: new Map(),
  loaded: false,
  load: async () => {
    const list = await api.images();
    set({ byHash: new Map(list.map((i) => [i.hash, i])), loaded: true });
  },
  add: (i) => {
    if (get().byHash.has(i.hash)) return;
    const m = new Map(get().byHash);
    m.set(i.hash, i);
    set({ byHash: m });
  },
  remove: (hash) => {
    const m = new Map(get().byHash);
    m.delete(hash);
    set({ byHash: m });
  },
}));

export const metaMap = (byHash: Map<string, ImageInfo>) => byHash as unknown as Map<string, ImageMeta>;
