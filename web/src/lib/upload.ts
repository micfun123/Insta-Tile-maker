import { api, ApiError, type ImageInfo } from '../api/client';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];
// Only a MIME wildcard opens the phone's photo picker (local + cloud photos); listing
// types or extensions makes Android fall back to the file browser. uploadFile filters.
export const ACCEPT_ATTR = 'image/*';

export function isHeic(f: File): boolean {
  return /^image\/hei[cf]/.test(f.type) || /\.hei[cf]$/i.test(f.name);
}

/**
 * HEIC is converted in the browser (the server only takes JPEG/PNG/WebP; there
 * is no production-ready pure-Go HEVC decoder). Safari decodes HEIC natively,
 * so try that first and fall back to heic2any (lazy-loaded, ~1 MB).
 */
async function heicToJpeg(f: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(f);
    const c = document.createElement('canvas');
    c.width = bmp.width;
    c.height = bmp.height;
    c.getContext('2d')!.drawImage(bmp, 0, 0);
    bmp.close();
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.92));
    if (blob) return blob;
  } catch {
    // not natively supported; fall through
  }
  const { default: heic2any } = await import('heic2any');
  const out = await heic2any({ blob: f, toType: 'image/jpeg', quality: 0.92 });
  return Array.isArray(out) ? out[0] : out;
}

export async function uploadFile(f: File): Promise<ImageInfo> {
  if (f.size > MAX_UPLOAD_BYTES) throw new Error(`${f.name}: larger than 25 MB`);
  let body: Blob = f;
  let name = f.name;
  if (isHeic(f)) {
    body = await heicToJpeg(f);
    name = name.replace(/\.hei[cf]$/i, '.jpg');
  } else if (f.type && !ACCEPTED.includes(f.type)) {
    throw new Error(`${f.name}: unsupported type (JPEG, PNG, WebP or HEIC)`);
  }
  try {
    return await api.upload(body, name);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'quota_exceeded') throw new Error('Storage quota exceeded — delete some photos in Settings');
    throw new Error(`${f.name}: ${e instanceof Error ? e.message : 'upload failed'}`);
  }
}

/** Uploads with limited concurrency, reporting each result. */
export async function uploadFiles(files: File[], onDone: (info: ImageInfo) => void, onError: (msg: string) => void, concurrency = 3) {
  const queue = [...files];
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (let f = queue.shift(); f; f = queue.shift()) {
        try {
          onDone(await uploadFile(f));
        } catch (e) {
          onError(e instanceof Error ? e.message : String(e));
        }
      }
    }),
  );
}
