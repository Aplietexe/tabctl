// Notices that the page prints. It stands still from then on, but this script world still answers.
import type { Tell } from './parts.ts';

export function prints(tell: Tell): void {
  const here = globalThis as {
    tabctlCameFirst?: true;
    tabctlMoves?: () => void;
    tabctlPrints?: boolean;
    tabctlPrinted?: number;
  };
  /** Until when what closes the print window may still be heard. */
  let closing = 0;
  /** The browser tells all frames in a page that it prints, the outer ones first. */
  const aroundPrints = (): boolean => {
    try {
      return parent !== window && (parent as { tabctlPrints?: boolean }).tabctlPrints === true;
    } catch {
      return false;
    }
  };
  /** Since when the page may have been printing, if this world came too late to hear it begin. */
  let late: number | undefined;
  const now = (does: boolean, since = Date.now()): void => {
    if (does && !here.tabctlPrints && !aroundPrints()) tell('prints', since);
    // How many are over. Two events can say so of the same one.
    if (!does && (here.tabctlPrints || late !== undefined)) here.tabctlPrinted = (here.tabctlPrinted ?? 0) + 1;
    here.tabctlPrints = does;
    late = undefined;
    closing = does ? Infinity : Date.now() + 3_000;
  };
  addEventListener('beforeprint', () => now(true));
  addEventListener('afterprint', () => now(false));
  // `document.open` takes all listeners off, also ours, and a receipt is often written that way. This one stays.
  // It comes later than `beforeprint`, so after a late start it can be about the print that was already told.
  matchMedia('print').addEventListener('change', ({ matches }) => now(matches, late));
  // A window that a page opened can print before this world is in it.
  if (!here.tabctlCameFirst) tell('prints', (late = Date.now()));

  // What closes the browser's print window looks to the page like a move within itself. In a page that stands still, only
  // its end is heard, up to a second later and without its beginning. That tells it from the page's own.
  let ours = false;
  let begun = false;
  for (const name of ['navigate', 'currententrychange'])
    navigation.addEventListener(name, (event) => {
      if (ours) event.stopImmediatePropagation();
      else begun = true;
    });
  navigation.addEventListener('navigatesuccess', (event) => {
    if (Date.now() < closing && !begun) event.stopImmediatePropagation();
    begun = false;
  });
  here.tabctlMoves = () => {
    closing = Date.now() + 30_000;
    ours = true;
    history.replaceState(history.state, '');
    ours = false;
  };
}
