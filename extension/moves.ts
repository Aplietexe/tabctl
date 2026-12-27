// Vivaldi's whole interface dies and starts again when a page opens a window just after its own tab has come from another
// window. A new tab comes that way (windows.ts), and one whose page does not begin to draw (src/program/relay/drawn.ts).
// So what can open a window waits for a while after a move, and a move waits for a while after that.
import { isKnownVivaldi } from './windows.ts';

/** On a busy computer it still happened after 0.1 s, and no more after 0.2 s. */
const APART_MS = 1_000;

const moved = new Map<number, number>();
const acted = new Map<number, number>();

/** Before a click, a key, or a script that acts as if there had been one. */
export async function mayOpen(tab: number): Promise<void> {
  if (!isKnownVivaldi()) return;
  for (;;) {
    const left = (moved.get(tab) ?? 0) + APART_MS - Date.now();
    if (left <= 0) break;
    await new Promise((next) => setTimeout(next, left));
  }
  acted.set(tab, Date.now());
}

export async function mayMove(tabs: readonly number[]): Promise<void> {
  if (!isKnownVivaldi()) return;
  // The tabs move together. Reserve that moment before waiting, or a stream of clicks can put it off forever.
  let at = Date.now();
  for (const tab of tabs) at = Math.max(at, (acted.get(tab) ?? 0) + APART_MS);
  for (const tab of tabs) moved.set(tab, at);
  const left = at - Date.now();
  if (left > 0) await new Promise((next) => setTimeout(next, left));
}

export function listen(): void {
  const comes = (tab: number): void => void moved.set(tab, Date.now());
  chrome.tabs.onDetached.addListener(comes);
  chrome.tabs.onAttached.addListener(comes);
  chrome.tabs.onRemoved.addListener((tab) => {
    moved.delete(tab);
    acted.delete(tab);
  });
}
