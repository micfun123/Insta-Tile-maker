import { create } from 'zustand';

export interface Toast {
  id: number;
  kind: 'info' | 'error' | 'success' | 'warn';
  text: string;
  action?: { label: string; run: () => void };
}

interface ToastState {
  toasts: Toast[];
  push: (t: Omit<Toast, 'id'>, ms?: number) => void;
  dismiss: (id: number) => void;
}

let seq = 0;

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (t, ms = 4500) => {
    const id = ++seq;
    set({ toasts: [...get().toasts.slice(-4), { ...t, id }] });
    if (ms > 0) setTimeout(() => get().dismiss(id), ms);
  },
  dismiss: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const toast = {
  info: (text: string) => useToasts.getState().push({ kind: 'info', text }),
  success: (text: string) => useToasts.getState().push({ kind: 'success', text }),
  warn: (text: string) => useToasts.getState().push({ kind: 'warn', text }, 7000),
  error: (text: string) => useToasts.getState().push({ kind: 'error', text }, 8000),
};
