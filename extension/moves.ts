// Vivaldi's whole interface dies and starts again when a page opens a window just after its own tab has come from another
// window. A new tab comes that way (windows.ts), and one whose page does not begin to draw (src/program/relay/drawn.ts).
// So what can open a window waits for a while after a move, and a move waits for a while after that.
import { isKnownVivaldi } from './windows.ts';

/** On a busy computer it still happened after 0.1 s, and no more after 0.2 s. */
const APART_MS = 1_000;

/** When it happened last in each tab. */
const moved = new Map<number, number>();
const acted = new Map<number, number>();

async function passes(since: ReadonlyMap<number, number>, tab: number): Promise<void> {
  for (;;) {
    const left = (since.get(tab) ?? 0) + APART_MS - Date.now();
    if (left <= 0) return;
    await new Promise((next) => setTimeout(next, left));
  }
}

/** Before a click, a key, or a script that acts as if there had been one. */
export async function mayOpen(tab: number): Promise<void> {
  if (!isKnownVivaldi()) return;
  await passes(moved, tab);
  acted.set(tab, Date.now());
}

export async function mayMove(tab: number): Promise<void> {
  await passes(acted, tab);
  moved.set(tab, Date.now());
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
