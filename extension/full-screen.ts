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
import { takeBack } from './focus.ts';
import { agentsWindow, isVivaldi } from './windows.ts';

const inFront = new Map<number, number>();

/** Whether the window of this tab can be over everything. Vivaldi does not say so. */
const covers = async (window: number): Promise<boolean> =>
  (await isVivaldi()) || (await chrome.windows.get(window)).state === 'fullscreen';

async function leave(tab: number): Promise<boolean> {
  const func = async (): Promise<boolean> => {
    if (!document.fullscreenElement) return false;
    await document.exitFullscreen();
    return true;
  };
  const [left] = await chrome.scripting.executeScript({ target: { tabId: tab }, func, injectImmediately: true });
  return left?.result === true;
}

const justNow = (): number => Date.now() - 100;
/** The browser tells of the tab and of its window, one right after the other. The first one does it. */
const leaving = new Set<number>();

/** `since`: a little before the browser told of it. Taken there, because a slow computer needs long for each question. */
async function check(tab: number, window: number, before: number | undefined, since: number): Promise<void> {
  if (!isUsed(tab) || !(await covers(window)) || leaving.has(tab)) return;
  leaving.add(tab);
  try {
    if (!(await leave(tab))) return;
    if (before !== undefined) await chrome.tabs.update(before, { active: true });
    if (window === (await agentsWindow())) await takeBack(since);
    tell({ on: 'asks', tab: tab as TabId, what: 'full screen', refused: true });
  } finally {
    leaving.delete(tab);
  }
}

export function listen(): void {
  void chrome.tabs.query({ active: true }).then((tabs) => {
    for (const { id, windowId } of tabs) if (id !== undefined) inFront.set(windowId, id);
  });
  // It fails when the tab is gone, and on the browser's own pages.
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    const before = inFront.get(windowId);
    inFront.set(windowId, tabId);
    void check(tabId, windowId, before, justNow()).catch(() => {});
  });
  chrome.windows.onFocusChanged.addListener((window) => {
    const since = justNow();
    void agentsWindow()
      .then((agents) => {
        const tab = inFront.get(window);
        return window === agents && tab !== undefined ? check(tab, window, undefined, since) : undefined;
      })
      .catch(() => {});
  });
}
