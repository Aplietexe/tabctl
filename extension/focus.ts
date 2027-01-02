// Chrome can focus the agents' window when it opens, when a page opens a popup, or when a script presses in it.
// Give the focus back in those cases and leave a deliberate switch alone.
import type { SeenPerson } from '../src/shared/channel.ts';
import { isAgents } from './debug.ts';
import { isKept } from './front.ts';
import { tell } from './port.ts';
import { agentsWindow, isOurPage, tabInFront, windowInFront } from './windows.ts';

const NONE = chrome.windows.WINDOW_ID_NONE;

/** The windows in which the person was, the latest first. */
let persons: readonly number[] = [];
/** What somebody outside says of them. */
let said: SeenPerson | undefined;
let since = 0;
/** null: nobody says it any more. */
export function isTold(seen: SeenPerson | null): void {
  if (!seen) persons = latest().filter((window) => window !== null);
  said = seen ?? undefined;
  tell({ on: 'front' });
}
/** Until somebody outside has looked, it is as known here. */
const latest = (): readonly (number | null)[] => (said && said.windows.length > 0 ? said.windows : persons);
const agents = new Set<number>();
/** From when and until when a window can get the focus from us. */
const comes = new Map<number, { readonly from: number; readonly until: number }>();
/** Once when it is made, and once more when the system shows it. A busy computer took 663 ms from one to the other. */
const OPENING_MS = 3_000;
/** The focus can still be on its way to a window that the person has left since. Nobody leaves one and is back so soon. */
const SOON_MS = 500;

export const isPersonIn = (window: number): boolean => window === latest()[0];
export const knownPersons = (): SeenPerson => ({ here: [], led: [], ...said, windows: latest() });
/** If nobody does, the browser knows it. */
export const saidPersons = (): SeenPerson | undefined => said && knownPersons();

const pendingTabFocus = new Set<{ readonly window: number }>();
/** While Chrome is paused, the system can focus a popup before Chrome reports it. */
async function expectTabFocus(window: number): Promise<void> {
  const one = { window };
  pendingTabFocus.add(one);
  for (let i = 0; i < 10 && pendingTabFocus.has(one); i++) {
    await new Promise((next) => setTimeout(next, SOON_MS / 10));
    await windowInFront().catch(() => undefined);
  }
  pendingTabFocus.delete(one);
}
function consumeTabFocus(window: number): boolean {
  if (isPersonIn(window)) return false;
  const one = [...pendingTabFocus].find((other) => other.window === window);
  return one !== undefined && pendingTabFocus.delete(one);
}

function mayCome(window: number, ms: number): void {
  const now = Date.now();
  comes.set(window, { from: now, until: Math.max(comes.get(window)?.until ?? 0, now + ms) });
}

/** This window is the agents'. If it has the focus already, it was taken for the person's. */
export function markAgents(window: number, ms = OPENING_MS): void {
  agents.add(window);
  mayCome(window, ms);
  const hadIt = isPersonIn(window);
  persons = persons.filter((other) => other !== window);
  if (hadIt) void sendBack();
}

/** After so many ms each. A system that is busy or refuses it says nothing of that. */
const AGAIN_MS = [100, 200, 400, 800];

/** Until when the focus that comes to the window the person was in last is our doing: they can be in another app. */
let returning = 0;
function giveBack(): void {
  const [window] = persons;
  if (window === undefined) return void findPerson();
  returning = Date.now() + 600;
  mayCome(window, 600);
  chrome.windows.update(window, { focused: true }).catch(() => {});
}

/**
 * They were in none of their windows since this worker was started, or closed the one they were in. Any of theirs is better
 * than the agents'.
 */
async function findPerson(): Promise<void> {
  const all = await chrome.windows.getAll({ windowTypes: ['normal'] }).catch(() => []);
  const theirs = all.find(({ id }) => id !== undefined && !agents.has(id))?.id;
  if (theirs === undefined || persons.length > 0) return;
  persons = [theirs];
  giveBack();
}

/** At once, and again for as long as a window that came by itself is still in front, such as `from`. */
async function sendBack(from?: number): Promise<void> {
  if (isKept()) return;
  giveBack();
  for (const ms of AGAIN_MS) {
    await new Promise((next) => setTimeout(next, ms));
    const now = await windowInFront().catch(() => undefined);
    if (now !== undefined && !isPersonIn(now) && (now === from || isOurDoing(now))) giveBack();
  }
}

function isOurDoing(window: number): boolean {
  const now = Date.now();
  if (isPersonIn(window)) return now < returning;
  const coming = comes.get(window);
  if (!coming || now >= coming.until) return false;
  // One of their own they can have left since, and be coming back.
  return agents.has(window) || since < coming.from || now - since < SOON_MS;
}

/** Tabs that a press is on its way to, and until when the focus that comes to their window is taken for its doing. */
const pressed = new Map<number, number>();
const PRESS = /^(mousePressed|touchStart)$/;
/**
 * In Chrome a press in the tab in front of a window brings that window to the front. That is so in the person's own tabs,
 * and nothing about the press changes it. So the front goes back to where the person is.
 */
export async function pressing<T>(tab: number, { type }: { type?: unknown }, run: () => Promise<T>): Promise<T> {
  if (typeof type !== 'string' || !PRESS.test(type)) return run();
  const latest = Date.now() + 600;
  pressed.set(tab, latest);
  try {
    return await run();
  } finally {
    pressed.set(tab, Math.min(latest, Date.now() + 100));
  }
}
function cameByPress(window: number): boolean {
  const now = Date.now();
  for (const [tab, until] of pressed) if (until < now) pressed.delete(tab);
  const front = tabInFront(window);
  return front !== undefined && pressed.has(front);
}

let looking: Promise<void> | undefined;
async function look(): Promise<void> {
  const [theirs, front] = await Promise.all([
    agentsWindow().catch(() => undefined),
    windowInFront().catch(() => undefined),
  ]);
  if (theirs !== undefined) agents.add(theirs);
  if (front !== undefined) persons = [front];
}

const whenFocused: ((window: number, at: number) => void)[] = [];
/**
 * `at`: the moment that is written down for whoever comes. Two listeners that each look at the clock were 128 ms apart on a
 * busy computer, though the browser told both of the same thing.
 */
export const onFocus = (listener: (window: number, at: number) => void): void => void whenFocused.push(listener);

async function hasFocus(window: number, at: number): Promise<void> {
  if (window === NONE) return;
  // At once if possible. A listener that comes after this one would ask the browser something first.
  if (looking) await looking;
  if (isKept()) return said ? undefined : isIn(window, at);
  const ours = isOurDoing(window) || consumeTabFocus(window) || cameByPress(window);
  if (isPersonIn(window)) returning = 0;
  else if (ours) return void sendBack(window);
  if (!ours) isIn(window, at);
}
/** The person came to this window. */
function isIn(window: number, at: number): void {
  if (!isPersonIn(window)) {
    persons = [window, ...persons.filter((other) => other !== window)];
    since = at;
  }
  tell({ on: 'front' });
}

/**
 * Something that the browser opened for an agent's page may have brought the agents' window to the front, after `moment`.
 * That was taken for the person's doing.
 */
export async function takeBack(moment: number, ms = 1_000): Promise<void> {
  const window = await agentsWindow();
  if (window === undefined) return;
  if (since < moment || !isPersonIn(window)) return mayCome(window, ms);
  markAgents(window, ms);
}

const empty = new Set<number>();
/**
 * Tabs that came with a window of their own, and that window. The browser tells of both before the window gets the focus.
 * So nothing has to be asked by then, and the front goes back sooner: a few ms can cost the person a key.
 */
const cameWith = new Map<number, number>();

export function listen(): void {
  looking = look().finally(() => (looking = undefined));
  chrome.windows.onFocusChanged.addListener((window) => {
    const at = Date.now();
    void hasFocus(window, at);
    for (const listener of whenFocused) listener(window, at);
  });
  chrome.windows.onRemoved.addListener((window) => {
    for (const known of [agents, comes, empty]) known.delete(window);
    const isOther = (other: number | null): boolean => other !== window;
    persons = persons.filter(isOther);
    if (said) said = { ...said, windows: said.windows.filter(isOther), here: said.here.filter(isOther) };
  });
  chrome.windows.onCreated.addListener(({ id }) => {
    if (id !== undefined) empty.add(id);
  });
  chrome.tabs.onAttached.addListener((_, { newWindowId }) => void empty.delete(newWindowId));
  chrome.tabs.onCreated.addListener((tab) => {
    const { id, windowId } = tab;
    if (agents.has(windowId)) {
      mayCome(windowId, 600);
      if (tab.active) void expectTabFocus(windowId);
    }
    if (!empty.delete(windowId)) return;
    if (isOurPage(tab)) markAgents(windowId);
    else if (id !== undefined) cameWith.set(id, windowId);
  });
  chrome.tabs.onRemoved.addListener((tab) => void cameWith.delete(tab));
  chrome.webNavigation.onCreatedNavigationTarget.addListener(({ sourceTabId, tabId }) => {
    const window = cameWith.get(tabId);
    if (window !== undefined && isAgents(sourceTabId)) markAgents(window);
  });
}
