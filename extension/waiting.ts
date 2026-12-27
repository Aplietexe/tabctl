// Vivaldi. A tab made in the agents' window takes the focus, and that window flashes over the person's. Made beside the
// person's tabs and then moved it does not, but with another app in front every way brings Vivaldi over it.
//
// So a few blank tabs wait in the agents' window. They are made while Vivaldi is in front, where nothing of it shows, or
// all in one moment when a tab has to be made anyway. Their address marks them, so they are found again after a restart.
//
// They wait asleep. When other windows cover the agents' window, such as a maximized one, Vivaldi stops drawing what is
// in it, and a page from before that never draws again for a script that comes to it later: no screenshots. One that is
// loaded while the window is covered does draw.
import { complete } from './complete.ts';
import { onPerson } from './focus.ts';
import { agentsWindow, isVivaldi, makeTab, openAgentsWindow, windowForTabs, windowInFront } from './windows.ts';

const COUNT = 4;
const MARK = 'about:blank#waiting';

const marked = (tab: chrome.tabs.Tab): boolean => tab.url === MARK || tab.pendingUrl === MARK;
type Known = chrome.tabs.Tab & { id: number };
const known = (tab: chrome.tabs.Tab): tab is Known => tab.id !== undefined;

// Each is given away once and never again: until its mark is off it still looks free, and two scripts got the same tab.
const given = new Set<number>();
export const isWaiting = (tab: chrome.tabs.Tab): boolean => marked(tab) && !(known(tab) && given.has(tab.id));

async function free(): Promise<Known[]> {
  const window = await agentsWindow();
  if (window === undefined) return [];
  return (await chrome.tabs.query({ windowId: window })).filter(known).filter((tab) => isWaiting(tab) && !tab.active);
}

const falling = new Map<number, Promise<number>>();
/** Gives its number: it gets a new one when it falls asleep. */
async function asleep(tab: Known): Promise<number> {
  if (tab.discarded || tab.status === 'unloaded') return tab.id;
  const falls = async (): Promise<number> => {
    // Before its page is there it has no mark yet.
    await complete(tab.id);
    return (await chrome.tabs.discard(tab.id))?.id ?? tab.id;
  };
  const there = falling.get(tab.id) ?? falls();
  falling.set(tab.id, there);
  return there;
}

/**
 * The system said that the person is in another app. Vivaldi on Windows can take itself for the one in front long after:
 * a window of it wanted to come there, and the system did not let it.
 */
let away = false;
const isBehind = async (): Promise<boolean> => away || (await windowInFront()) === undefined;

export async function wouldShow(count: number, system: boolean | undefined): Promise<boolean> {
  away = system ?? away;
  return (await isVivaldi()) && (await isBehind()) && (await free()).length < count;
}

let filling: Promise<unknown> | null = null;
function fillOnce(work: () => Promise<unknown>): void {
  filling ??= work()
    .catch(() => {})
    .finally(() => (filling = null));
}

export function fill(): void {
  fillOnce(async () => {
    if (!(await isVivaldi())) return;
    for (;;) {
      const window = await windowForTabs();
      const there = await free();
      await Promise.all(there.map(asleep));
      if (window === undefined || there.length >= COUNT || (await isBehind())) return;
      await makeTab(MARK, window);
    }
  });
}

export async function take(): Promise<number> {
  if (!(await isVivaldi())) {
    const { id } = await makeTab('about:blank', await openAgentsWindow([]));
    if (id !== undefined) return id;
    throw Error('The browser did not open a tab.');
  }
  // the first ones come with the window: one flash instead of one for each
  const window = await openAgentsWindow(Array.from({ length: COUNT + 1 }, () => MARK));
  for (const tab of await free()) {
    if (given.has(tab.id)) continue;
    given.add(tab.id);
    const id = await asleep(tab);
    given.add(id);
    await chrome.tabs.reload(id);
    fill();
    return id;
  }
  // Who is in front has to be known before this tab changes it.
  const shows = await isBehind();
  const making = makeTab('about:blank', window);
  if (shows) fillOnce(() => Promise.all(Array.from({ length: COUNT }, () => makeTab(MARK, window))));
  const { id } = await making;
  fill();
  if (id === undefined) throw Error('The browser did not open a tab.');
  return id;
}

/**
 * From inside: a blank address set with `tabs.update` makes the page the extension's own, and the browser closes it when
 * the extension starts again.
 */
export async function unmark(tab: number, run: (expression: string) => Promise<unknown>): Promise<void> {
  if (given.has(tab) && marked(await chrome.tabs.get(tab))) await run("history.replaceState(null, '', 'about:blank')");
}

let empty = 0;
/** Nothing but our page and waiting tabs left, twice in a row: the window goes. */
export async function closeWhenEmpty(): Promise<void> {
  const window = await agentsWindow();
  if (window === undefined) return;
  const tabs = await chrome.tabs.query({ windowId: window });
  const ours = chrome.runtime.getURL('agents.html');
  if (!tabs.every((tab) => tab.url === ours || isWaiting(tab))) empty = 0;
  else if (++empty > 1) {
    empty = 0;
    await chrome.windows.remove(window);
  }
}

export function listen(): void {
  onPerson(() => (away = false));
  chrome.windows.onFocusChanged.addListener(fill);
}
