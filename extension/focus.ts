// Chrome can focus the agents' window when it opens, when a page opens a popup, or when a script presses in it.
// Give the focus back in those cases and leave a deliberate switch alone.
import type { Kind, Ops, Place } from '../src/shared/channel.ts';
import { isAgents } from './debug.ts';
import { tell } from './port.ts';
import { agentsWindow, isOurPage, tabInFront, windowInFront } from './windows.ts';

const NONE = chrome.windows.WINDOW_ID_NONE;

let persons: number[] = [];
let since = 0;
const agents = new Set<number>();
/** From when and until when a window can get the focus from us. */
const comes = new Map<number, { readonly from: number; readonly until: number }>();
/** Once when it is made, and once more when the system shows it. A busy computer took 663 ms from one to the other. */
const OPENING_MS = 3_000;
/** The focus can still be on its way to a window that the person has left since. Nobody leaves one and is back so soon. */
const SOON_MS = 500;

export const isPersonIn = (window: number): boolean => window === persons[0];
/** The last one of theirs in which they were, also while they are in another app or in one of the agents'. */
export const personsWindow = (): number | undefined => persons.find((window) => !agents.has(window));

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
  if (!hadIt) return;
  if (hasHelper) void asksWhose(window, Date.now(), 'agents');
  else void sendBack();
}

/** After so many ms each. A system that is busy or refuses it says nothing of that. */
const AGAIN_MS = [100, 200, 400, 800];

// On Windows and macOS a helper sees the person's own clicks, and the other apps. So it knows where they are, and the browser
// can only guess. All below about times is for when there is no helper, or when it does not answer.

type Answer = Omit<Ops['whose']['give'], 'id'>;
let hasHelper = false;
export const isWatched = (is: boolean): void => void (hasHelper = is);
const questions = new Map<number, (answer: Answer) => void>();
let asked = 0;
export function answered({ id, ...answer }: Ops['whose']['give']): void {
  if (id !== 0) questions.get(id)?.(answer);
  else void (answer.is === 'back' ? brings(answer.at) : asksAgain());
}
/** Chrome does not tell of each window that comes to the front. */
async function asksAgain(): Promise<void> {
  const window = await windowInFront().catch(() => undefined);
  if (window !== undefined) await hasFocus(window, Date.now());
}
const placeOf = ({ left = 0, top = 0, width = 0, height = 0 }: chrome.windows.Window): Place => ({
  left,
  top,
  width,
  height,
});
/** A program that is busy with a script answers later. */
const ANSWER_MS = 500;
function ask(kind: Kind, at: Place): Promise<Answer | undefined> {
  const id = ++asked;
  const answer = new Promise<Answer | undefined>((done) => {
    questions.set(id, done);
    setTimeout(done, ANSWER_MS, undefined);
  });
  tell({ on: 'inFront', id, kind, at });
  return answer.finally(() => questions.delete(id));
}
async function brings(at: Place | null): Promise<void> {
  const all = at ? await chrome.windows.getAll().catch(() => []) : [];
  // Points can be rounded in two ways.
  const isNear = (one: number, other: number): boolean => Math.abs(one - other) <= 2;
  const isIt = (one: chrome.windows.Window): boolean => {
    const { left, top, width, height } = placeOf(one);
    if (!at) return false;
    return isNear(left, at.left) && isNear(top, at.top) && isNear(width, at.width) && isNear(height, at.height);
  };
  const theirs = all.find((one) => isIt(one) && one.id !== undefined && !agents.has(one.id))?.id ?? personsWindow();
  if (theirs === undefined) return;
  // It would come out of the Dock.
  const { state } = (await chrome.windows.get(theirs).catch(() => undefined)) ?? {};
  if (state !== 'minimized') await chrome.windows.update(theirs, { focused: true }).catch(() => {});
}
const kindOf = (window: number): Kind => (agents.has(window) ? 'agents' : cameByPress(window) ? 'pressed' : 'persons');

/** This window is in front. Is the person there? If not, they get back what they had. False if nobody knows. */
async function asksWhose(window: number, at: number, kind: Kind, again = 0): Promise<boolean> {
  const its = await chrome.windows.get(window).catch(() => undefined);
  if (!its) return true;
  const answer = await ask(kind, placeOf(its));
  if (!answer) return false;
  const isStill = (await windowInFront().catch(() => undefined)) === window;
  // It can have become known meanwhile that an agent opened it.
  if (isStill && kind !== 'agents' && agents.has(window)) return asksWhose(window, at, 'agents', again);
  if (answer.is === 'person' && isStill) isIn(window, at);
  if (answer.is !== 'back') return true;
  await brings(answer.at);
  const ms = AGAIN_MS[again];
  if (ms === undefined) return true;
  await new Promise((next) => setTimeout(next, ms));
  if ((await windowInFront().catch(() => undefined)) === window) await asksWhose(window, at, kind, again + 1);
  return true;
}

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

/**
 * Tabs that a press is on its way to, or whose page asks something, and until when the focus that comes to their window is
 * taken for its doing.
 */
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
  const kind = kindOf(window);
  // At once if possible. A listener that comes after this one would ask the browser something first.
  if (looking) await looking;
  if (hasHelper) {
    if (await asksWhose(window, at, kind)) return;
    // Nobody answered, and that took a while.
    if ((await windowInFront().catch(() => undefined)) !== window) return;
  }
  const ours = isOurDoing(window) || consumeTabFocus(window) || cameByPress(window);
  if (isPersonIn(window)) returning = 0;
  else if (ours) return void sendBack(window);
  if (!ours) isIn(window, at);
}
/** The person came to this window, or is still there. */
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
    persons = persons.filter((other) => other !== window);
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
  // On a Mac the question of a page brings the browser over other apps.
  chrome.debugger.onEvent.addListener(({ tabId }, method) => {
    if (tabId !== undefined && method === 'Page.javascriptDialogOpening') pressed.set(tabId, Date.now() + 600);
  });
  chrome.webNavigation.onCreatedNavigationTarget.addListener(({ sourceTabId, tabId }) => {
    const window = cameWith.get(tabId);
    if (window !== undefined && isAgents(sourceTabId)) markAgents(window);
  });
}
