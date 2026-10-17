import { useEffect, useState } from 'react';
import type { ProjectDoc } from '../model/types';
import { stripThumbnail } from '../lib/export';

/** Server thumbnail if present; otherwise rendered client-side from the doc. */
export function TemplateThumb({ doc, src, className = '' }: { doc: ProjectDoc; src?: string | null; className?: string }) {
  const [url, setUrl] = useState<string | null>(src ?? null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (src && !failed) {
      setUrl(src);
      return;
    }
    let live = true;
    stripThumbnail(doc, new Map(), 120).then(
      (u) => live && setUrl(u),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [doc, src, failed]);
  return url ? (
    <img src={url} alt="" onError={() => setFailed(true)} className={`max-h-full max-w-full rounded-md object-contain shadow ${className}`} />
  ) : (
    <div className={`h-16 w-full animate-pulse rounded-md bg-ink-700 ${className}`} />
  );
}
