// An imitation of an X server, for the window managers of window-manager.ts, the helper that keeps the keyboard in the
// person's app (src/os/front-helper.ts) and a browser. What anybody asks for happens at once here. All hear of it in the
// same order, and each comes to it when they like.
import { NONE, type Win } from '../../src/core/names.ts';
import type { Screen } from '../../src/os/front-helper.ts';
import type { ScreenEvent } from '../../src/os/x11.ts';
import type { WindowManager } from './window-manager.ts';

/** What stands in a property. */
export type Value = string | readonly (number | string)[];
/** No window has this number. */
export const ROOT = -1 as Win;
export const STATE = '_NET_WM_STATE';
export const DESK = '_NET_WM_DESKTOP';
/** A window with this one is on all desktops. */
export const EVERY_DESK = 0xffff_ffff;
export const WM_STATE = 'WM_STATE';
export const SHOWN_DESK = '_NET_CURRENT_DESKTOP';
export const STACK = '_NET_CLIENT_LIST_STACKING';
/** The windows in the order in which they came. */
export const LIST = '_NET_CLIENT_LIST';
export const HINTS = 'WM_HINTS';
/** In the first number of these: the second one says whether it takes keys, and its app wants somebody to look there. */
export const [SAYS_KEYS, URGENT] = [1, 256];
export const USER_TIME = '_NET_WM_USER_TIME';

/** What the app of a window hears. */
export type AppEvent =
  | { readonly is: 'focused' | 'left' | 'hidden' | 'changed' | 'pressed'; readonly win: Win }
  | { readonly is: 'asked'; readonly win: Win; readonly answers: () => void };

/** One of its functions, and what that is given. */
export type Call<T> = {
  [Name in keyof T]: T[Name] extends (...given: infer Given) => void ? readonly [Name, ...Given] : never;
}[keyof T];
export function calls<T>(one: T, [name, ...given]: Call<T>): void {
  (one[name] as (...all: unknown[]) => void).apply(one, given);
}

/** What the window manager hears, and what it does when it comes to it. */
export interface Message {
  /** Nothing if it is only about the time. */
  readonly does?: Call<WindowManager>;
  /** Nothing comes of it if the window manager does not have this window then. */
  readonly about?: Win;
  /** When it happened, if the message says so. Not all do. */
  readonly stamp?: number;
  /** For a test: what else happens when the window manager is through with it. */
  follows?: ((manager: WindowManager) => void) | undefined;
}

export class Server {
  /** Its clock. */
  now = 1;
  /** It has the keyboard. NONE: nobody, or something that is no window of an app. */
  focus: Win = NONE;
  /** Who had it cannot be seen any more, and nobody has got it since. */
  isNowhere = false;
  /** The mouse is over it. */
  mouse: Win | undefined = NONE;
  /** A menu is open, and takes the next click, wherever that is. */
  menu: Win = NONE;
  /** When the person last did something that is for no window. */
  signed = -Infinity;
  toHelper: ScreenEvent[] = [];
  toManager: Message[] = [];
  toApps: (event: AppEvent) => void = () => {};
  /** The keyboard went where it is then. What was asked for earlier comes too late. */
  private since = 0;
  private values = new Map<Win, Map<string, Value>>([[ROOT, new Map()]]);
  private shown = new Set<Win>();
  /** The helper wants to hear of these. */
  private heard = new Set<Win>([ROOT]);

  /** No app hears of what happens on it. */
  copy(): Server {
    return Object.assign(new Server(), this, {
      toApps: () => {},
      toHelper: [...this.toHelper],
      toManager: [...this.toManager],
      values: new Map([...this.values].map(([win, its]) => [win, new Map(its)])),
      shown: new Set(this.shown),
      heard: new Set(this.heard),
    });
  }

  // ---- what stands on windows

  read(win: Win, name: string): Value | undefined {
    return this.values.get(win)?.get(name);
  }
  states(win: Win): readonly string[] {
    const value = this.read(win, STATE);
    return typeof value === 'object' ? value.map((state) => String(state).slice(STATE.length + 1)) : [];
  }
  takesKeys(win: Win): boolean {
    const [flags = 0, input] = this.numbers(win, HINTS);
    return (flags & SAYS_KEYS) === 0 || input !== 0;
  }
  isUrgent(win: Win): boolean {
    return ((this.numbers(win, HINTS)[0] ?? 0) & URGENT) !== 0;
  }
  numbers(win: Win, name: string): readonly number[] {
    return (this.read(win, name) ?? []) as readonly number[];
  }
  /** The helper only hears of what is new, and the window manager of all. It can take the time from it. */
  write(win: Win, name: string, value: Value | undefined): void {
    const values = this.values.get(win);
    if (!values) return;
    const isNew = String(values.get(name)) !== String(value);
    if (value === undefined) values.delete(name);
    else values.set(name, value);
    if (isNew) this.tells(win, { is: 'changed', win, name });
    if (isNew && name === STATE) this.toApps({ is: 'changed', win });
    const about = win === ROOT ? NONE : win;
    const does: Message['does'] = name === HINTS ? ['accepts', win] : name === STATE ? ['reads', win] : undefined;
    this.toManager.push({ stamp: this.now, about, ...(does && { does }) });
  }
  private tells(win: Win, event: ScreenEvent): void {
    if (this.heard.has(win)) this.toHelper.push(event);
  }
  listens(win: Win): void {
    if (this.values.has(win)) this.heard.add(win);
  }
  /** Another helper starts, and hears nothing of what was before. */
  forgetsHelper(): void {
    [this.toHelper, this.heard] = [[], new Set([ROOT])];
  }

  // ---- windows

  has(win: Win): boolean {
    return this.values.has(win);
  }
  makes(win: Win): void {
    this.values.set(win, new Map());
    this.toHelper.push({ is: 'made', win });
  }
  /** Its app wants to show it, and so the window manager gets it. */
  maps(win: Win, app: number): void {
    this.toManager.push({ does: ['meets', win, app] });
  }
  /** A menu or the like. No window manager gets it. */
  pops(win: Win, values: Readonly<Record<string, Value>>): void {
    this.values.set(win, new Map(Object.entries(values)));
    this.menu = win;
    this.toHelper.push({ is: 'shown', win });
  }
  shows(win: Win): void {
    if (this.values.has(win)) this.shown.add(win);
  }
  /** `isFirst`: before what is around it. The other way that takes the keyboard from it before it is hidden itself. */
  hides(win: Win, isFirst = true): void {
    if (!this.shown.delete(win)) return;
    const loses = (): void => {
      if (win === this.focus) this.goes(NONE, true);
    };
    if (!isFirst) loses();
    this.tells(win, { is: 'unmapped', win });
    this.toApps({ is: 'hidden', win });
    loses();
  }
  /** Its app closes it. */
  drops(win: Win): void {
    this.toManager.push({ does: ['closes', win], about: win });
    if (win === this.menu) {
      this.menu = NONE;
      this.toHelper.push({ is: 'hidden', win });
    }
    this.hides(win);
    this.values.delete(win);
    this.heard.delete(win);
  }

  // ---- the keyboard

  /** Somebody sends it there. */
  gives(win: Win, stamp = this.now): void {
    if (stamp < this.since || (win !== NONE && !this.shown.has(win))) return;
    this.since = stamp;
    if (win !== this.focus || this.isNowhere) this.goes(win, false);
  }
  private goes(win: Win, isNowhere: boolean): void {
    const before = this.focus;
    [this.focus, this.isNowhere] = [win, isNowhere];
    if (before !== NONE) {
      this.tells(before, { is: 'left', win: before });
      this.toApps({ is: 'left', win: before });
    }
    if (win !== NONE) {
      this.tells(win, { is: 'focus', win });
      this.toApps({ is: 'focused', win });
    }
    this.toManager.push({ does: isNowhere ? ['loses', before] : ['hears', before, win] });
  }
  /** Somebody says once more that it has it. */
  repeats(win: Win): void {
    this.tells(win, { is: 'focus', win });
    this.toApps({ is: 'focused', win });
    this.toManager.push({ does: ['hears', NONE, win] });
  }
  /** A window has it by now, and the window manager will hear of that. */
  get isComing(): boolean {
    return this.toManager.some(({ does }) => does?.[0] === 'hears' && does[2] !== NONE);
  }

  /** Something was written on the screen that only tells the time. */
  ticks(): void {
    this.toManager.push({ stamp: this.now });
  }

  // ---- what people and apps want of the window manager

  asks(win: Win, by: 'person' | 'app' | 'helper'): void {
    const [stamp, isByPerson] = [this.now, by !== 'app'];
    this.toHelper.push({ is: 'wants', win, isByPerson, isOwn: by === 'helper', stamp });
    this.wishes(isByPerson ? ['wants', win] : ['asks', win, stamp], win);
  }
  /** NONE is what is behind all windows. So is a window that is not there any more. */
  presses(win: Win): void {
    const stamp = this.now;
    this.mouse = this.shown.has(win) ? win : NONE;
    this.toHelper.push({ is: 'press', stamp });
    if (this.menu !== NONE) return this.toApps({ is: 'pressed', win: this.menu });
    this.toManager.push({ stamp, does: ['hearsPress', this.mouse, stamp], about: this.mouse });
  }
  /** On something that no window manager has, such as a message of an app. */
  pressesElsewhere(): void {
    [this.mouse, this.signed] = [undefined, this.now];
    this.toHelper.push({ is: 'press', stamp: this.now });
    if (this.menu !== NONE) this.toApps({ is: 'pressed', win: this.menu });
  }
  /** For a shortcut that works everywhere, whichever app has the keyboard. */
  grabs(isOver = false): void {
    this.signed = this.now;
    if (this.focus !== NONE) this.tells(this.focus, { is: 'grab', isOver });
  }
  /** The app gets the click when the window manager is through with it. */
  lets(win: Win): void {
    if (this.values.has(win)) this.toApps({ is: 'pressed', win });
  }
  /** Alt+Tab, so many times. */
  switches(times: number): void {
    this.grabs();
    this.toManager.push({ stamp: this.now, does: ['switches', times, this.now] });
  }
  /** Its app wants it over all others, or not any more. */
  lifts(win: Win, isOn: boolean): void {
    if (isOn) this.toHelper.push({ is: 'lifted', win });
    this.wishes(['sets', win, 'over', isOn], win);
  }
  wishes(does: Call<WindowManager>, about: Win = NONE, follows?: Message['follows']): void {
    this.toManager.push({ does, about, follows });
  }
  /** To what came last. */
  adds(follows: Message['follows']): void {
    this.toManager.at(-1)!.follows = follows;
  }
}

/** All that the helper needs of X11. With each question that it asks, others can do something before the answer comes. */
export function screenOf(server: Server, managerName: string, meanwhile = (): void => {}): Screen {
  /** They came with an answer, and the helper has not taken them yet. */
  const queue: ScreenEvent[] = [];
  function answers<T>(look: () => T): T {
    meanwhile();
    const found = look();
    queue.push(...server.toHelper.splice(0));
    return found;
  }
  const values = <T>(win: Win, name: string): readonly T[] =>
    answers(() => {
      const value = server.read(win, name);
      return (typeof value === 'object' ? value : []) as readonly T[];
    });
  const numbers = (win: Win, name: string): readonly number[] => values(win, name);
  const isManaged = (win: Win): boolean => win > 0 && numbers(win, WM_STATE).length > 0;
  /** While it does this, the server listens to nobody else. */
  function tells(win: Win, has: boolean): void {
    for (const one of [!has, has]) server.toApps({ is: one ? 'focused' : 'left', win });
  }
  const focused = (): Win | undefined =>
    answers(() => (server.read(server.focus, WM_STATE) ? server.focus : undefined));
  function hasMore(): boolean {
    answers(() => {});
    return queue.length > 0;
  }
  return {
    root: ROOT,
    EVERY_DESK,
    hearsPresses: true,
    numbers,
    names: values<string>,
    text: (win, name) =>
      answers(() => {
        const value = server.read(win, name);
        return typeof value === 'string' ? value : '';
      }),
    write: (win, name, value) => server.write(win, name, value),
    remove: (win, name) => server.write(win, name, undefined),
    managerName: () => managerName,
    clock: () => answers(() => server.now),
    stampOf: (moment) => moment,
    now: () => server.now,
    isManaged,
    focused,
    shown: () => answers(() => (server.menu === NONE ? [] : [server.menu])),
    under: (all) => answers(() => [NONE, ...all].find((win) => win === server.mouse)),
    listen: (win) => server.listens(win),
    activate: (win) => server.asks(win, 'helper'),
    minimise: (win) => server.wishes(['minimises', win], win),
    moveTo: (win, desk = EVERY_DESK) => server.wishes(['sends', win, desk], win),
    showDesk: (desk) => server.wishes(['goes', desk, server.now]),
    setState(win, state, isOn) {
      const kind = state.slice(STATE.length + 1);
      const isMark = kind === 'DEMANDS_ATTENTION';
      server.wishes(isMark ? ['marks', win, isOn] : ['sets', win, kind === 'ABOVE' ? 'over' : 'under', isOn], win);
    },
    focus: (win) => {
      const had = focused() === win;
      server.gives(win);
      if (had) server.repeats(win);
      server.ticks();
    },
    lower: (win) => server.wishes(['lowers', win], win),
    putOver: (win, other) => server.wishes(['putsOver', win, other], win),
    putUnder: (win, other) => server.wishes(['putsUnder', win, other], win),
    askManager: (round) => server.wishes(['answers', round]),
    askWindow: (win, round) =>
      server.toApps({ is: 'asked', win, answers: () => void server.toHelper.push({ is: 'passed', round }) }),
    pretend: (win, has) => {
      if (server.focus !== win) tells(win, has);
    },
    repeat: (win) => tells(win, server.focus === win),
    hasMore,
    willChange: (win, name) =>
      hasMore() && queue.some((one) => one.is === 'changed' && one.win === win && one.name === name),
    *events() {
      while (hasMore()) yield queue.shift()!;
    },
    finish: () => answers(() => {}),
  };
}
