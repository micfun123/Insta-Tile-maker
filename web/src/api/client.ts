import type { ProjectDoc } from '../model/types';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public body: unknown,
  ) {
    super(message);
  }
}

export class NetworkError extends Error {}

function csrfToken(): string {
  const m = document.cookie.match(/(?:^|;\s*)cs_csrf=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

export async function request<T>(method: string, path: string, body?: unknown, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (method !== 'GET' && method !== 'HEAD') headers.set('X-CSRF-Token', csrfToken());
  let payload: BodyInit | undefined;
  if (body instanceof Blob) {
    payload = body;
  } else if (body !== undefined) {
    headers.set('Content-Type', 'application/json');
    payload = JSON.stringify(body);
  }
  let res: Response;
  try {
    res = await fetch(path, { ...init, method, headers, body: payload, credentials: 'same-origin' });
  } catch (e) {
    throw new NetworkError(e instanceof Error ? e.message : 'Network error');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const d = (data ?? {}) as { error?: string; message?: string };
    if (res.status === 401) window.dispatchEvent(new CustomEvent('cs:unauthenticated'));
    throw new ApiError(res.status, d.error ?? 'http_' + res.status, d.message ?? res.statusText, data);
  }
  return data as T;
}

// ---- types ----

export interface User {
  id: number;
  email: string;
  name: string;
  picture: string;
}

export type LinkStatus = 'none' | 'active' | 'expired';

export interface Me {
  user: User;
  gphotos: LinkStatus;
  storage: { used: number; quota: number };
}

export interface ImageInfo {
  hash: string;
  width: number;
  height: number;
  size: number;
  source: 'upload' | 'gphotos';
  gphotosId?: string;
  filename?: string;
  takenAt?: string;
  createdAt: number;
}

export interface ProjectSummary {
  id: string;
  name: string;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface Project extends ProjectSummary {
  doc: ProjectDoc;
}

export interface Template {
  id: string;
  name: string;
  doc: ProjectDoc;
  isBuiltin: boolean;
  hasThumb: boolean;
  shareId: string | null;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface PickerSession {
  sessionId: string;
  pickerUri: string;
  pollIntervalMs: number;
  timeoutMs: number;
}

export interface PickerStatus {
  state: 'picking' | 'importing' | 'done' | 'expired' | 'failed' | 'cancelled';
  mediaItemsSet: boolean;
  pollIntervalMs: number;
}

export const api = {
  me: () => request<Me>('GET', '/api/me'),
  logout: () => request<void>('POST', '/auth/logout'),

  images: () => request<ImageInfo[]>('GET', '/api/images'),
  upload: (blob: Blob, filename: string) =>
    request<ImageInfo>('POST', '/api/images', blob, { headers: { 'X-Filename': filename.slice(0, 200) } }),
  deleteImage: (hash: string) => request<void>('DELETE', `/api/images/${hash}`),

  projects: () => request<ProjectSummary[]>('GET', '/api/projects'),
  project: (id: string) => request<Project>('GET', `/api/projects/${id}`),
  createProject: (name: string, doc: ProjectDoc) => request<Project>('POST', '/api/projects', { name, doc }),
  saveProject: (id: string, body: { name?: string; doc?: ProjectDoc; version: number }) =>
    request<Project>('PUT', `/api/projects/${id}`, body),
  deleteProject: (id: string) => request<void>('DELETE', `/api/projects/${id}`),

  templates: () => request<Template[]>('GET', '/api/templates'),
  createTemplate: (name: string, doc: ProjectDoc, thumb?: string) => request<Template>('POST', '/api/templates', { name, doc, thumb }),
  updateTemplate: (id: string, body: { name?: string; doc?: ProjectDoc; thumb?: string; version: number }) =>
    request<Template>('PUT', `/api/templates/${id}`, body),
  deleteTemplate: (id: string) => request<void>('DELETE', `/api/templates/${id}`),
  shareTemplate: (id: string) => request<{ shareId: string; url: string }>('POST', `/api/templates/${id}/share`),
  unshareTemplate: (id: string) => request<void>('DELETE', `/api/templates/${id}/share`),
  shared: (shareId: string) => request<{ name: string; doc: ProjectDoc; hasThumb: boolean }>('GET', `/api/shared/${shareId}`),
  importShared: (shareId: string) => request<Template>('POST', `/api/shared/${shareId}/import`),

  gphotosStatus: () => request<{ status: LinkStatus }>('GET', '/api/gphotos/status'),
  gphotosDisconnect: () => request<void>('DELETE', '/api/gphotos/link'),
  createPicker: () => request<PickerSession>('POST', '/api/gphotos/sessions'),
  pollPicker: (id: string) => request<PickerStatus>('GET', `/api/gphotos/sessions/${encodeURIComponent(id)}`),
  cancelPicker: (id: string) => request<void>('DELETE', `/api/gphotos/sessions/${encodeURIComponent(id)}`),
};

export const imageUrl = (hash: string, thumb = false) => `/api/images/${hash}${thumb ? '/thumb' : ''}`;

export const authMode = () => request<{ password: boolean }>('GET', '/auth/mode');
export const passwordLogin = (password: string) => request<void>('POST', '/auth/password', { password });

export function loginUrl(returnTo = location.pathname + location.search) {
  return `/auth/google/login?return=${encodeURIComponent(returnTo)}`;
}

export function photosConsentUrl(returnTo = location.pathname) {
  return `/auth/google/photos?return=${encodeURIComponent(returnTo)}`;
}
