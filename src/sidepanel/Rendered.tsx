import { useEffect, useMemo, useRef } from 'react';
import { hydrateImages, renderMarkdown } from '../shared/render';

/** Shows clip Markdown as formatted content, including stored pictures. */
export function Rendered({ markdown, className }: { markdown: string; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => renderMarkdown(markdown), [markdown]);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    void hydrateImages(node);
    return () => {
      for (const img of node.querySelectorAll<HTMLImageElement>('img[data-cnimg]')) {
        if (img.src.startsWith('blob:')) URL.revokeObjectURL(img.src);
      }
    };
  }, [html]);

  return <div ref={ref} className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
