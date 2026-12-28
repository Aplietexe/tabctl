// With focus emulation Chrome can let a page fill just its tab. Leave it alone in that case.
// If the window itself goes fullscreen, exit and return the focus to the person.
import type { TabId } from '../src/shared/names.ts';
import { isUsed } from './debug.ts';
import { tell } from './port.ts';
import { onFocus, takeBack } from './focus.ts';
import { agentsWindow, onInFront, tabInFront } from './windows.ts';

/**
 * The browser can tell of the tab and of its window before the page has the screen: 28 ms on a slow computer. A page that
 * nobody asked again then stayed over everything. A person who goes to a tab and lets it fill the screen takes longer.
 */
const COMES_MS = { tab: 300, window: 1_000 };

async function leave(tab: number, within: number): Promise<boolean> {
  const func = async (ms: number): Promise<boolean> => {
    if (!document.fullscreenElement)
      await new Promise<unknown>((done) => {
        document.addEventListener('fullscreenchange', done, { once: true });
        setTimeout(() => {
          document.removeEventListener('fullscreenchange', done);
          done(undefined);
        }, ms);
      });
    if (!document.fullscreenElement) return false;
    await document.exitFullscreen();
    return true;
  };
  const target = { tabId: tab };
  const [left] = await chrome.scripting.executeScript({ target, func, args: [within], injectImmediately: true });
  return left?.result === true;
}

/** Tab activation and window focus can report the same transition. Keep input back while Chrome exits it. */
const leaving = new Map<number, Promise<void>>();
const RESTORE_MS = 3_000;
export const settled = (tab: number): Promise<void> | undefined => leaving.get(tab);

async function check(tab: number, window: number, before: number | undefined, since: number): Promise<void> {
  if (!isUsed(tab) || (await chrome.windows.get(window)).state !== 'fullscreen' || leaving.has(tab)) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  leaving.set(tab, promise);
  const limit = setTimeout(resolve, RESTORE_MS);
  void promise.then(() => leaving.delete(tab));
  try {
    if (!(await leave(tab, before === undefined ? COMES_MS.window : COMES_MS.tab))) return;
    if (before !== undefined) await chrome.tabs.update(before, { active: true });
    if (window === (await agentsWindow())) await takeBack(since, RESTORE_MS);
    tell({ on: 'asks', tab: tab as TabId, what: 'full screen', refused: true });
  } finally {
    clearTimeout(limit);
    resolve();
  }
}

export function listen(): void {
  // It fails when the tab is gone, and on the browser's own pages.
  onInFront((tab, window, before) => {
    // The browser can have told of its window right before.
    void check(tab, window, before, Date.now() - 100).catch(() => {});
  });
  onFocus((window, at) => {
    void agentsWindow()
      .then((agents) => {
        const tab = tabInFront(window);
        return window === agents && tab !== undefined ? check(tab, window, undefined, at) : undefined;
      })
      .catch(() => {});
  });
}
