import type { Tell } from './parts.ts';

/**
 * Tells when the page has begun to draw. A browser takes presses and keys from then on. Not from the moment that the page
 * itself is told of as its first paint: a window that is out of sight has none.
 *
 * A window that a page opened behind another one is painted once in Vivaldi, and never asked for a frame. It takes
 * presses from that one time on.
 */
export function drawn(tell: Tell): void {
  if (window !== top) return;
  // A window that a page opened keeps this world when its first, empty document makes room for the real one.
  const mine = document;
  const say = (): void => {
    if (document === mine) tell('drawn');
  };
  let left = 3;
  const next = (): void => (left-- > 0 ? void requestAnimationFrame(next) : say());
  next();
  new PerformanceObserver((_, observer) => {
    observer.disconnect();
    setTimeout(say, 500);
  }).observe({ type: 'paint', buffered: true });
}
