import { seemInFront } from './debug.ts';
import { isPersonIn, markAgents, makingIn, visited } from './focus.ts';

const OUR_PAGE = chrome.runtime.getURL('agents.html');

export const isOurPage = (tab: chrome.tabs.Tab): boolean => tab.url === OUR_PAGE || tab.pendingUrl === OUR_PAGE;

export async function agentsWindow(): Promise<number | undefined> {
  const [ours] = await chrome.tabs.query({ url: OUR_PAGE });
  return ours?.windowId;
}

// Only a yes is remembered: when the browser starts there may be no window yet.
let vivaldi = false;
export async function isVivaldi(): Promise<boolean> {
  vivaldi ||= (await chrome.windows.getAll()).some((window) => 'vivExtData' in window);
  return vivaldi;
}
/** The same without waiting, for what must keep its order. By then somebody has asked. */
export const isKnownVivaldi = (): boolean => vivaldi;

/** Asked of all windows: `getLastFocused` keeps naming the agents' window in Vivaldi on macOS after a restart. */
export const windowInFront = async (): Promise<number | undefined> =>
  (await chrome.windows.getAll()).find((window) => window.focused)?.id;

/**
 * An ordinary window of the person's, if possible the one they are in: another one could come to the front. Vivaldi shows a
 * new tab least when it is made there and then moved.
 */
async function personsWindow(agents: number): Promise<number | undefined> {
  const all = await chrome.windows.getAll({ windowTypes: ['normal'] });
  const ordinary = all.flatMap(({ id, incognito }) => (id === undefined || id === agents || incognito ? [] : [id]));
  return visited().find((window) => ordinary.includes(window)) ?? ordinary[0];
}

/** Puts a tab into the agents' window without that window coming over the person's. */
export async function makeTab(url: string, agents: number, at: number = -1): Promise<chrome.tabs.Tab> {
  const beside = (await isVivaldi()) ? await personsWindow(agents) : undefined;
  const make = (windowId: number) => chrome.tabs.create({ url, windowId, active: false });
  if (beside === undefined) return make(agents);
  const tab = await makingIn(beside, () => make(beside));
  if (tab.id !== undefined) await chrome.tabs.move(tab.id, { windowId: agents, index: at });
  return tab;
}

/** So many points. Three were enough. */
const STRIP = 4;

/**
 * Vivaldi draws nothing in a window that is covered completely, and a page that loads there never has a picture. On macOS
 * a maximized window of the person's leaves the place beside the Dock free, and there a strip of the agents' window
 * shows. Windows has no such place.
 */
async function stickOut(id: number): Promise<void> {
  if (!(await isVivaldi()) || (await chrome.runtime.getPlatformInfo()).os !== 'mac') return;
  const { left = 0, top = 0, width = 0, height = 0 } = await chrome.windows.get(id);
  const displays = await chrome.system.display.getInfo();
  const isOn = ({ bounds: { left: x, top: y, ...size } }: chrome.system.display.DisplayUnitInfo): boolean =>
    left >= x && left < x + size.width && top >= y && top < y + size.height;
  const display = displays.find(isOn);
  if (!display) return;
  const { bounds, workArea: free } = display;
  const [right, bottom] = [free.left + free.width, free.top + free.height];
  const at =
    bottom < bounds.top + bounds.height
      ? { left, top: bottom + STRIP - height }
      : free.left > bounds.left
        ? { left: free.left - STRIP, top }
        : right < bounds.left + bounds.width
          ? { left: right + STRIP - width, top }
          : // the Dock hides itself
            undefined;
  if (!at) return;
  // It opens maximized if the person's is.
  await chrome.windows.update(id, { state: 'normal' });
  await chrome.windows.update(id, { ...at, width, height });
}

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
/** What Vivaldi gives a page before it has laid out the window. */
const NO_SIZE_YET = 300;
/**
 * In Vivaldi a tab that comes with the agents' window, or before that is laid out, keeps the wrong size, so that each of
 * its pages hears `resize`. On a busy computer it often never loads at all.
 */
export async function laidOut(tab?: number): Promise<void> {
  if (!(await isVivaldi())) return;
  for (const end = Date.now() + 5_000; Date.now() < end; await new Promise((next) => setTimeout(next, 20))) {
    const page = tab === undefined ? (await chrome.tabs.query({ url: OUR_PAGE }))[0] : await chrome.tabs.get(tab);
    if (page?.width && page.height && !(page.width === NO_SIZE_YET && page.height === NO_SIZE_YET)) return;
  }
}

export async function windowForTabs(): Promise<number | undefined> {
  const window = await (making ?? agentsWindow());
  if (window !== undefined) await laidOut();
  return window;
}

/** The same, and a new one with tabs for `urls` if there is none. All who need it at the same moment get the same one. */
export async function openAgentsWindow(urls: readonly string[]): Promise<number> {
  const there = await windowForTabs();
  if (there !== undefined) return there;
  making ??= (async () => {
    const window = await chrome.windows.create({ url: OUR_PAGE, focused: false });
    if (window?.id === undefined) throw Error('The browser did not open a window.');
    const { id } = window;
    void stickOut(id).catch(() => {});
    await chrome.storage.local.set({ window: id });
    // found by its page from now on, so wait until the browser knows that page
    while ((await agentsWindow()) === undefined) await new Promise((next) => setTimeout(next, 20));
    await laidOut();
    await Promise.all(urls.map((url) => makeTab(url, id)));
    return id;
  })().finally(() => (making = null));
  return making;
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
  await makeTab(OUR_PAGE, window, 0);
  const [front] = await chrome.tabs.query({ active: true, windowId: window });
  if (front?.id !== undefined && (await windowInFront()) !== window) await keepOursInFront(front.id);
}

/**
 * Chrome shows what a page opens as the tab in front of its window. There every press would bring the agents' window over
 * the person's, and what another app has in front would be lost for good. So our own page goes back in front. The other one
 * hears nothing of it.
 */
export async function keepOursInFront(tab: number): Promise<void> {
  if (await isVivaldi()) return;
  const [ours] = await chrome.tabs.query({ url: OUR_PAGE });
  const { windowId, active } = await chrome.tabs.get(tab);
  // Unless the person is looking at that window.
  if (ours?.id === undefined || !active || windowId !== ours.windowId || isPersonIn(windowId)) return;
  // No waiting: a question that is open stops the reply.
  void seemInFront(tab).catch(() => {});
  await chrome.tabs.update(ours.id, { active: true });
}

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
    for (const listener of whenInFront) listener(tabId, windowId, before);
  });
  chrome.tabs.onRemoved.addListener((tab) => void shown.delete(tab));
  chrome.windows.onRemoved.addListener((window) => void inFront.delete(window));
}
