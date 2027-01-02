import { seemInFront, wasUsed } from './debug.ts';
import { isPersonIn, markAgents } from './focus.ts';
import { hadInput } from './front.ts';

const OUR_PAGE = chrome.runtime.getURL('agents.html');

export const isOurPage = (tab: chrome.tabs.Tab): boolean => tab.url === OUR_PAGE || tab.pendingUrl === OUR_PAGE;

export async function agentsWindow(): Promise<number | undefined> {
  const [ours] = await chrome.tabs.query({ url: OUR_PAGE });
  return ours?.windowId;
}

export const windowInFront = async (): Promise<number | undefined> =>
  (await chrome.windows.getAll()).find((window) => window.focused)?.id;

const shown = new Set<number>();
let showing = false;
export const isShowing = (): boolean => showing;

async function show(tab: number): Promise<void> {
  if (shown.has(tab)) return;
  const { active, windowId } = await chrome.tabs.get(tab);
  const [ours] = await chrome.tabs.query({ url: OUR_PAGE });
  if (active || ours?.id === undefined || windowId !== ours.windowId || isPersonIn(windowId)) return;
  showing = true;
  try {
    await chrome.tabs.update(tab, { active: true });
    await chrome.tabs.update(ours.id, { active: true });
  } finally {
    showing = false;
  }
}

let last: Promise<unknown> = Promise.resolve();
/**
 * On a Mac Chrome takes the page of a tab for one below the screen until the tab has been in front of its window once.
 * There it is for some 20 ms, before it has a page that could hear of it. The window itself stays where it is. One after
 * the other, or the wrong one stays there.
 */
export function showOnce(tab: number): Promise<void> {
  const done = last.then(() => show(tab));
  last = done.catch(() => {});
  return done;
}

let making: Promise<number> | null = null;
let empty: number | undefined;

/** Concurrent scripts share the lookup and, if needed, the new window. */
export function openAgentsWindow(): Promise<number> {
  empty = undefined;
  return (making ??= open().finally(() => (making = null)));
}

async function open(): Promise<number> {
  const there = await agentsWindow();
  if (there !== undefined) return there;
  const window = await chrome.windows.create({ url: OUR_PAGE, focused: false });
  if (window?.id === undefined) throw Error('The browser did not open a window.');
  const { id } = window;
  await chrome.storage.local.set({ window: id });
  // The next script finds this window by its page. Wait for Chrome to list it, unless the person closes it before that.
  while ((await agentsWindow()) === undefined) {
    await chrome.windows.get(id);
    await new Promise((next) => setTimeout(next, 20));
  }
  return id;
}

/** Close a window that has held only our own page for two checks in a row. */
export async function closeWhenEmpty(): Promise<void> {
  const window = await agentsWindow();
  if (window === undefined) return;
  const tabs = await chrome.tabs.query({ windowId: window });
  if (tabs.some((tab) => tab.url !== OUR_PAGE)) empty = undefined;
  else if (empty !== window) empty = window;
  else {
    empty = undefined;
    await chrome.windows.remove(window);
  }
}

export async function remember(): Promise<void> {
  const window = await agentsWindow();
  await (window === undefined ? chrome.storage.local.remove('window') : chrome.storage.local.set({ window }));
}

/**
 * Browsers close an extension's pages when it is loaded again, and then nothing marks the agents' window. Its number is on
 * disk. Only for the browser that gave it: one that is killed right after its start is followed by one that gives the same
 * numbers again, and then it can be a window of the person's.
 */
export async function markAgain(): Promise<void> {
  const { window } = await chrome.storage.local.get<{ window?: number }>('window');
  if (window === undefined || (await agentsWindow()) !== undefined) return;
  const there = await chrome.windows.get(window).catch(() => null);
  if (!there) return;
  markAgents(window, 0);
  await chrome.tabs.create({ url: OUR_PAGE, windowId: window, active: false });
  const [front] = await chrome.tabs.query({ active: true, windowId: window });
  if (front?.id !== undefined && (await windowInFront()) !== window) await keepOursInFront(front.id);
}

/**
 * Chrome shows what a page opens as the tab in front of its window. There every press would bring the agents' window over
 * the person's, and what another app has in front would be lost for good. So our own page goes back in front. The other one
 * hears nothing of it.
 */
export async function keepOursInFront(tab: number): Promise<void> {
  const [ours] = await chrome.tabs.query({ url: OUR_PAGE });
  const { windowId, active } = await chrome.tabs.get(tab);
  // Unless the person is looking at that window.
  if (ours?.id === undefined || !active || windowId !== ours.windowId || isPersonIn(windowId)) return;
  // No waiting: a question that is open stops the reply.
  void seemInFront(tab).catch(() => {});
  await chrome.tabs.update(ours.id, { active: true });
}

/** The page that was in front there before this one goes back in front. */
async function putsBack(tab: number, before: number): Promise<void> {
  void seemInFront(tab).catch(() => {});
  await chrome.tabs.update(before, { active: true }).catch(() => {});
}
/**
 * What a page opens comes in front of its window also if that page is behind, where nobody but an agent can have pressed. A
 * popup has room for one tab. What its page opens in another one comes in front of the window that the browser takes for the
 * last one used, and that can be the person's. So it goes to those of the agents.
 */
export async function keepsApart(tab: number, opener: number): Promise<void> {
  const [{ windowId, active }, from] = await Promise.all([chrome.tabs.get(tab), chrome.tabs.get(opener)]);
  const [ours, before] = [await agentsWindow(), cameOver.get(tab)];
  if (windowId === ours) return keepOursInFront(tab);
  const isBeside = windowId === from.windowId;
  // The person can have pressed there, if they see it.
  const isTheirs = isBeside ? before === opener : isPersonIn(from.windowId) && !hadInput(opener);
  if (before === undefined || isTheirs) return;
  if (active) await putsBack(tab, before);
  if (!isBeside && ours !== undefined) await chrome.tabs.move(tab, { windowId: ours, index: -1 });
}

/** Which tab was in front of its window when each new one came there. Nothing for the first one of a window. */
const cameOver = new Map<number, number>();
/** The same for tabs of agents that were behind and come in front because their page asks whether it may be left. */
const askedOver = new Map<number, number | undefined>();
/** By window. By the time that the browser answers which tab it is, an agent can have closed that one. */
const inFront = new Map<number, number>();
export const tabInFront = (window: number): number | undefined => inFront.get(window);
type CameToFront = (tab: number, window: number, before: number | undefined) => void;
const whenInFront: CameToFront[] = [];
export const onInFront = (listener: CameToFront): void => void whenInFront.push(listener);

export function listen(): void {
  void chrome.tabs.query({ active: true }).then((tabs) => {
    for (const { id, windowId } of tabs) if (id !== undefined && !inFront.has(windowId)) inFront.set(windowId, id);
  });
  chrome.tabs.onActivated.addListener(({ tabId, windowId }) => {
    shown.add(tabId);
    const before = inFront.get(windowId);
    inFront.set(windowId, tabId);
    if (askedOver.has(tabId)) askedOver.set(tabId, before);
    for (const listener of whenInFront) listener(tabId, windowId, before);
  });
  chrome.tabs.onCreated.addListener(({ id, windowId }) => {
    const before = inFront.get(windowId);
    if (id !== undefined && before !== undefined) cameOver.set(id, before);
  });
  chrome.tabs.onRemoved.addListener((tab) => {
    shown.delete(tab);
    cameOver.delete(tab);
    askedOver.delete(tab);
  });
  chrome.debugger.onEvent.addListener(({ tabId: tab }, method, params) => {
    if (tab === undefined || !wasUsed(tab)) return;
    const isInFront = [...inFront.values()].includes(tab);
    const { type } = (params ?? {}) as { type?: string };
    if (method === 'Page.javascriptDialogOpening' && type === 'beforeunload' && !isInFront)
      askedOver.set(tab, undefined);
    if (method !== 'Page.javascriptDialogClosed') return;
    const before = askedOver.get(tab);
    askedOver.delete(tab);
    if (before !== undefined && isInFront) void putsBack(tab, before);
  });
  chrome.windows.onRemoved.addListener((window) => void inFront.delete(window));
}
