// What people, other programs and the helper do with a browser on X11, real or imitated, and what can be seen of it then, by
// an extension and on the screen. Windows and tabs have small numbers, in the order in which they came.
import type { Win } from '../../src/core/names.ts';
import type { Screen } from '../../src/os/front-helper.ts';
import type { Reaction } from './browser-imitation.ts';
import type { View } from './window-acts.ts';

export interface BrowserActs {
  /** By an extension. `isSecret`: of a private session, by another program. */
  opensWindow(kind: 'normal' | 'popup', isBehind: boolean, isSecret: boolean): void;
  /** Another app gives it an address. */
  opensLink(): void;
  /** By an extension, in this window. */
  addsTab(win: Win, isBehind: boolean): void;
  showsTab(tab: number): void;
  closesTab(tab: number): void;
  /** By an extension: at the end of that window, or into one of its own. */
  movesTab(tab: number, win: Win): void;
  partsTab(tab: number, isBehind: boolean): void;
  /** By an extension. */
  brings(win: Win): void;
  closesWindow(win: Win): void;
  /** By an extension that wants somebody to look there. */
  flashes(win: Win, isOn: boolean): void;
  /** Through the debugger, and then its page does this. */
  presses(tab: number, reaction: Reaction): void;
  /** Through the debugger too: the Tab key. Nothing in the page takes the keyboard, so that goes out of the page. */
  goesOut(tab: number): void;
  /** With the mouse. */
  clicksPage(win: Win, reaction: Reaction): void;
  /** One letter, wherever the person is. */
  types(): void;
  /** Its page shows a message by itself, wherever the person is. */
  alerts(tab: number): void;
  /** A page that asks or shows something stands still until then. If it asked whether it may be left, it stays. */
  answers(): void;
  /** It is told that this window has the keyboard, also if it is hidden. */
  believes(win: Win): void;
  /** Or that it does not. */
  doubts(win: Win): void;
  /** And this time what is true. */
  learns(win: Win): void;
}
export type BrowserAct = {
  [Name in keyof BrowserActs]: readonly [Name, ...Parameters<BrowserActs[Name]>];
}[keyof BrowserActs];

export interface BrowserView {
  readonly screen: View;
  /** Windows that it wanted in front since the last time, one after the other. */
  readonly asked: readonly Win[];
  /** And those that it wanted over all others since then. */
  readonly lifted: readonly Win[];
  /** What the extension heard since then. */
  readonly heard: readonly string[];
  /** The pages that got a letter since then. */
  readonly typed: readonly string[];
  /** All that the extension sees of each: its kind, whether it has the keyboard, its tabs, and the one in front. */
  readonly windows: readonly string[];
  /** It was in front last, of all and of the normal ones. */
  readonly last: readonly Win[];
  /** Those that have the title of the tab in front. */
  readonly named: readonly Win[];
  readonly hasMenu: boolean;
}
/** A window that a page opens is wanted three times until it has the keyboard, and once in twenty a fourth time. */
export const wanted = (asked: readonly Win[]): readonly Win[] =>
  asked.filter((win, i) => asked.slice(0, i).filter((one) => one === win).length < 3);
export const KIND = '_NET_WM_WINDOW_TYPE';
export const hasMenu = (x: Screen): boolean => x.shown().some((win) => x.names(win, KIND).includes(`${KIND}_MENU`));

type Numbers = readonly (string | number | boolean | null)[];
type Event = { addListener(listener: (...given: never[]) => void): void };
interface Events {
  readonly windows: Readonly<Record<'onCreated' | 'onRemoved' | 'onFocusChanged', Event>>;
  readonly tabs: Readonly<Record<'onCreated' | 'onActivated' | 'onAttached' | 'onRemoved', Event>>;
  readonly webNavigation: Readonly<Record<'onBeforeNavigate' | 'onCreatedNavigationTarget', Event>>;
  readonly debugger: Readonly<Record<'onEvent' | 'onDetach', Event>>;
}
/**
 * Writes down what an extension hears of windows and tabs. T: a tab, W: a window. In the real browser it is given to the
 * extension of the test as text, so it uses nothing from outside.
 */
export function records({ windows, tabs, webNavigation, debugger: tool }: Events, log: Numbers[]): void {
  const on = (event: Event, pick: (...given: never[]) => Numbers | undefined): void =>
    event.addListener((...given) => {
      const what = pick(...given);
      if (what) log.push(what);
    });
  on(windows.onCreated, (its: { id: number; type: string }) => ['new window W', its.id, its.type]);
  on(windows.onRemoved, (id: number) => ['closed W', id]);
  on(windows.onFocusChanged, (id: number) => ['keyboard W', id]);
  on(tabs.onCreated, (its: { id: number; windowId: number; active: boolean; openerTabId?: number }) => [
    'new tab T W T',
    its.id,
    its.windowId,
    its.openerTabId ?? null,
    its.active,
  ]);
  on(tabs.onActivated, (its: { tabId: number; windowId: number }) => ['in front T W', its.tabId, its.windowId]);
  on(tabs.onAttached, (id: number, its: { newWindowId: number }) => ['moved T W', id, its.newWindowId]);
  on(tabs.onRemoved, (id: number, its: { windowId: number; isWindowClosing: boolean }) => [
    'closed T W',
    id,
    its.windowId,
    its.isWindowClosing,
  ]);
  on(webNavigation.onBeforeNavigate, (its: { tabId: number; frameId: number }) =>
    its.frameId === 0 ? ['goes to a page T', its.tabId] : undefined,
  );
  on(webNavigation.onCreatedNavigationTarget, (its: { sourceTabId: number; tabId: number }) => [
    'opened by a page T T',
    its.tabId,
    its.sourceTabId,
  ]);
  on(tool.onEvent, (of: { tabId: number }, method: string, params: { type?: string }) => {
    if (method === 'Page.javascriptDialogOpening') return ['question T', of.tabId, params.type ?? null];
    return method === 'Page.javascriptDialogClosed' ? ['answered T', of.tabId] : undefined;
  });
  on(tool.onDetach, (of: { tabId: number }, why: string) => ['detached T', of.tabId, why]);
}

/** In the numbers of the test. `ids`: the browser's own. */
export function said(log: readonly Numbers[], names: Names): readonly string[] {
  return log.map(([name, ...what]) => {
    const kinds = String(name).match(/\b[TW]\b/g) ?? [];
    const words = what.map((one, i) => {
      if (one === null) return 'none';
      if (kinds[i] === 'W') return one === -1 ? 'nobody' : `window ${names.windows.get(Number(one)) ?? '?'}`;
      return kinds[i] === 'T' ? `tab ${names.tabs.get(Number(one)) ?? '?'}` : String(one);
    });
    return [String(name).replaceAll(/ [TW]\b/g, ''), ...words].join(' ');
  });
}
/** From the browser's numbers to those of the test. */
export interface Names {
  readonly windows: Map<number, Win>;
  readonly tabs: Map<number, number>;
}
/** Each new window gets a number that none had before. */
export const nextWin = (all: ReadonlyMap<Win, Win>, { windows }: Names): Win =>
  (Math.max(0, ...all.keys(), ...windows.values()) + 1) as Win;
/** Each new tab gets the next number. */
export function namesTabs(log: readonly Numbers[], { tabs }: Names): void {
  for (const [name, id] of log) if (String(name).startsWith('new tab')) tabs.set(Number(id), tabs.size + 1);
}
/** As `windows.getAll` gives it. */
export interface SeenWindow {
  readonly id: number;
  readonly type: string;
  readonly focused: boolean;
  readonly tabs: readonly {
    readonly id: number;
    readonly active: boolean;
    readonly title?: string;
    readonly status?: string;
  }[];
}
export function told(windows: readonly SeenWindow[], names: Names): readonly string[] {
  return windows
    .toSorted((a, b) => a.id - b.id)
    .map(({ id, type, focused, tabs }) => {
      const all = tabs.map((tab) => (tab.active ? `[${names.tabs.get(tab.id)}]` : names.tabs.get(tab.id)));
      return `${names.windows.get(id)} ${type}${focused ? ', has the keyboard' : ''}: ${all.join(' ')}`;
    });
}
export const EVERY_KIND = ['normal', 'popup', 'panel', 'app', 'devtools'];
