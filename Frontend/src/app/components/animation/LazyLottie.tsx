import { lazy, Suspense, useEffect, useState } from 'react';
import type { LottieComponentProps } from 'lottie-react';

/**
 * The animation player (lottie, ~300 KB) loads after the page has painted and the browser is idle, so
 * it never slows the first view. Until then an empty box of the same size holds the place (no layout
 * jump). Same props as lottie-react's default export.
 */
const Lottie = lazy(() => import('lottie-react'));

export default function LazyLottie(props: LottieComponentProps) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const w = window as any;
    let idle: number | undefined;
    const t = window.setTimeout(() => {
      if (typeof w.requestIdleCallback === 'function') idle = w.requestIdleCallback(() => setReady(true), { timeout: 2500 });
      else setReady(true);
    }, 800);
    return () => {
      window.clearTimeout(t);
      if (idle !== undefined && typeof w.cancelIdleCallback === 'function') w.cancelIdleCallback(idle);
    };
  }, []);
  const placeholder = <div className={props.className} style={props.style} aria-hidden />;
  if (!ready) return placeholder;
  return (
    <Suspense fallback={placeholder}>
      <Lottie {...(props as any)} />
    </Suspense>
  );
}
