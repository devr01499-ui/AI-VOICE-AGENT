import { lazy, Suspense, useEffect, useState } from 'react';

const SiteChatWidget = lazy(() => import('./SiteChatWidget'));

/**
 * Loads the website assistant a moment after the page has painted, so it never delays the first view
 * (F1) or the page's loading score; its code is a separate chunk.
 */
export default function SiteChatMount({ onNavigate }: { onNavigate: (path: string) => void }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const w = window as any;
    let idle: number | undefined;
    const t = window.setTimeout(() => {
      if (typeof w.requestIdleCallback === 'function') idle = w.requestIdleCallback(() => setReady(true), { timeout: 2000 });
      else setReady(true);
    }, 1500);
    return () => {
      window.clearTimeout(t);
      if (idle !== undefined && typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(idle);
    };
  }, []);
  if (!ready) return null;
  return (
    <Suspense fallback={null}>
      <SiteChatWidget onNavigate={onNavigate} />
    </Suspense>
  );
}
