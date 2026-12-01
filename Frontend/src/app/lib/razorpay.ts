/**
 * Razorpay Checkout is loaded only where it is needed (the pricing/billing page), not on every page:
 * it is ~350 KB of third-party code that used to slow down every visit.
 * - prefetchRazorpay(): start loading in the background (pricing page, after it has painted).
 * - loadRazorpay(): wait until window.Razorpay is ready (at checkout); false if it cannot load.
 */
const CHECKOUT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';
let loading: Promise<boolean> | null = null;

export function loadRazorpay(timeoutMs = 10_000): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if ((window as any).Razorpay) return Promise.resolve(true);
  if (loading) return loading;
  loading = new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      window.clearTimeout(timer);
      if (!ok) loading = null; // allow a retry on the next click
      resolve(ok);
    };
    const timer = window.setTimeout(() => done(Boolean((window as any).Razorpay)), timeoutMs);
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${CHECKOUT_SRC}"]`);
    const s = existing ?? document.createElement('script');
    s.addEventListener('load', () => done(Boolean((window as any).Razorpay)));
    s.addEventListener('error', () => {
      s.remove();
      done(false);
    });
    if (!existing) {
      s.src = CHECKOUT_SRC;
      s.async = true;
      document.head.appendChild(s);
    }
  });
  return loading;
}

/** Starts loading in the background once the browser is idle (no effect if already loaded). */
export function prefetchRazorpay(): void {
  if (typeof window === 'undefined' || (window as any).Razorpay || loading) return;
  const w = window as any;
  const start = () => { void loadRazorpay(); };
  if (typeof w.requestIdleCallback === 'function') w.requestIdleCallback(start, { timeout: 3000 });
  else window.setTimeout(start, 1500);
}
