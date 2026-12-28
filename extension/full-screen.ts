// Vivaldi lets a page fill the screen from a tab behind. The tab comes to the front of its window, and that window goes
// over everything with the keyboard. Mostly the page is refused before that (asks.ts). Here is the rest: a frame of
// another site, a page without https, the button of a video. The page has to leave it at once, as with Escape, and the
// browser gives the window its size back.
//
// Chrome refuses a page behind. In front of the agents' window it lets the page fill only its tab, as long as the debugger
// makes the page take itself for focused, which Playwright asks for. Nobody sees that, so the page may have it.
import type { TabId } from '../src/shared/names.ts';
import { isUsed } from './debug.ts';
import { tell } from './port.ts';
import { onFocus, takeBack } from './focus.ts';
import { agentsWindow, isVivaldi, onInFront, tabInFront } from './windows.ts';

/** Whether the window of this tab can be over everything. Vivaldi does not say so. */
const covers = async (window: number): Promise<boolean> =>
  (await isVivaldi()) || (await chrome.windows.get(window)).state === 'fullscreen';

/**
 * The browser can tell of the tab and of its window before the page has the screen: 28 ms on a slow computer. A page that
 * nobody asked again then stayed over everything. A person who goes to a tab and lets it fill the screen takes longer.
 */
const COMES_MS = { tab: 300, window: 1_000 };

/** False when the page does not get the screen within so many ms, and when it is leaving it already. */
async function leave(tab: number, within: number): Promise<boolean> {
  const func = async (ms: number): Promise<boolean> => {
    const here = globalThis as { leaves?: boolean };
    if (!document.fullscreenElement && ms > 0)
      await new Promise<unknown>((done) => {
        document.addEventListener('fullscreenchange', done, { once: true });
        setTimeout(() => {
          document.removeEventListener('fullscreenchange', done);
          done(undefined);
        }, ms);
      });
    // The browser tells of the tab and of its window, one right after the other. The first one does it.
    if (!document.fullscreenElement || here.leaves) return false;
    here.leaves = true;
    try {
      await document.exitFullscreen();
      return true;
    } finally {
      here.leaves = false;
    }
  };
  const target = { tabId: tab };
  const [left] = await chrome.scripting.executeScript({ target, func, args: [within], injectImmediately: true });
  return left?.result === true;
}

/** The page can lose the screen before its window begins to grow. If it still has not by then, it never will. */
const GROWS_MS = 500;
const SETTLES_MS = 3_000;
const settling = new Map<number, Promise<void>>();
/**
 * For a click or a key. A page that had the screen gets its size back in steps, up to a quarter of a second later on a
 * busy computer. The browser throws away what is clicked before the page has drawn in it, and reports that all went well.
 */
export const settled = (tab: number): Promise<void> | undefined => settling.get(tab);

async function settles(tab: number, { width = 0, height = 0 }: chrome.tabs.Tab): Promise<void> {
  const began = Date.now();
  let hasGrown = false;
  for (; ; await new Promise((next) => setTimeout(next, 20))) {
    const now = await chrome.tabs.get(tab);
    if (hasGrown && now.width === width && now.height === height) break;
    // The window may already have grown when we first asked. Then it comes back smaller.
    const larger = (now.width ?? 0) > width || (now.height ?? 0) > height;
    hasGrown ||= larger;
    const elapsed = Date.now() - began;
    if (!larger && elapsed > GROWS_MS) break;
    if (elapsed > SETTLES_MS) return;
  }
  const func = (): Promise<void> =>
    new Promise((done) => void requestAnimationFrame(() => void requestAnimationFrame(() => done())));
  await chrome.scripting.executeScript({ target: { tabId: tab }, func, injectImmediately: true });
}

/** Clicks and keys wait from now on, until what comes back is called. */
function hold(tab: number): (until?: Promise<void>) => void {
  const { promise, resolve } = Promise.withResolvers<void>();
  settling.set(tab, promise);
  void promise.then(() => settling.get(tab) === promise && settling.delete(tab));
  setTimeout(resolve, SETTLES_MS);
  return resolve;
}

/** `since`: when the browser told of it. Taken there, because a slow computer needs long for each question. */
async function check(tab: number, window: number, before: number | undefined, since: number): Promise<void> {
  if (!isUsed(tab) || !(await covers(window))) return;
  const earlier = settling.get(tab);
  let goOn = hold(tab);
  let hasLeft = false;
  try {
    const was = await chrome.tabs.get(tab);
    hasLeft = await leave(tab, 0);
    if (!hasLeft) {
      goOn(earlier);
      hasLeft = await leave(tab, before === undefined ? COMES_MS.window : COMES_MS.tab);
      if (!hasLeft) return;
      goOn = hold(tab);
    }
    void settles(tab, was)
      .catch(() => {})
      .then(() => goOn());
    if (before !== undefined) await chrome.tabs.update(before, { active: true });
    if (window === (await agentsWindow())) await takeBack(since, SETTLES_MS);
    tell({ on: 'asks', tab: tab as TabId, what: 'full screen', refused: true });
  } finally {
    if (!hasLeft) goOn(earlier);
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
