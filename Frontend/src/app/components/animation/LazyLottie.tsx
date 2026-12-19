import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { LottieComponentProps, LottieRefCurrentProps } from 'lottie-react';

/**
 * The animation player (lottie, ~300 KB) loads after the page has painted and the browser is idle, so
 * it never slows the first view. Until then an empty box of the same size holds the place (no layout
 * jump). Same props as lottie-react's default export.
 *
 * It plays only while it is on screen. A looping animation that keeps running off screen makes the
 * browser redraw and hand its layers to the compositor every frame: on a slow phone the home page's
 * loops kept the main thread busy all the time, even with nothing moving in view, and made scrolling
 * stutter. With "reduce motion" switched on it shows one still frame (the last one for an animation
 * that plays once, the middle one for a loop) and never plays.
 */
const Lottie = lazy(() => import('lottie-react'));

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function LazyLottie(props: LottieComponentProps) {
  const [ready, setReady] = useState(false);
  const [near, setNear] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const player = useRef<LottieRefCurrentProps | null>(null);
  const watcher = useRef<IntersectionObserver | null>(null);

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

  // Load the player only when the box comes within a screen's reach.
  useEffect(() => {
    if (near) return;
    const el = holder.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setNear(true); }, { rootMargin: '300px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [near, ready]);

  useEffect(() => () => watcher.current?.disconnect(), []);

  const onDOMLoaded = () => {
    const p = player.current;
    if (!p) return;
    if (prefersReducedMotion()) {
      const frames = p.getDuration(true) || 0;
      p.goToAndStop(Math.max(0, props.loop === false ? frames - 1 : Math.floor(frames / 2)), true);
      return;
    }
    const box = p.animationContainerRef.current;
    if (!box || typeof IntersectionObserver === 'undefined') { p.play(); return; }
    watcher.current?.disconnect();
    watcher.current = new IntersectionObserver((entries) => {
      const visible = entries.some((e) => e.isIntersecting);
      if (visible && props.autoplay !== false) p.play();
      else p.pause();
    });
    watcher.current.observe(box);
  };

  const placeholder = <div ref={holder} data-lottie="waiting" className={props.className} style={props.style} aria-hidden />;
  if (!ready || !near) return placeholder;
  return (
    <Suspense fallback={placeholder}>
      <Lottie {...(props as any)} data-lottie="player" autoplay={false} lottieRef={player} onDOMLoaded={onDOMLoaded} />
    </Suspense>
  );
}
