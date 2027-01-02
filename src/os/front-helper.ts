// Tells the core what happens on a screen of X11, in the order of the X server, and does what the core says. No keys are read.
//
// The screen comes from outside, so that a test can play one. Each line that this reads is something that only the
// extension knows (`FrontNews`). What it says is for the program (front-watch.ts).
import {
  type Before,
  Front,
  type FrontEvent,
  type FrontOrder,
  type LastInput,
  type Look,
  type Windows,
} from '../core/front.ts';
import { mannerOf } from '../core/front-manner.ts';
import { NONE, type Win, type WindowId } from '../core/names.ts';
import type { FrontNews, SeenInput, SeenWindow } from './system.ts';
import type { ScreenEvent } from './x11.ts';

export type Screen = Omit<typeof import('./x11.ts'), 'libraries' | 'waits'>;
type Change = Extract<ScreenEvent, { is: 'changed' }>;
export interface Around {
  /** Process IDs. */
  readonly browser: number;
  readonly own: number;
  isRunning(id: number): boolean;
  says(line: string): void;
}

/** Whoever has not answered by then is stuck. Nothing waits for that. */
const STUCK_MS = 1_000;
/** The first questions to the window manager have numbers from here on, and those of the core are lower. */
const FIRST = 2 ** 28;
/** So many of these. Then it starts though something goes on all the time. */
const MOST_FIRST = 20;
const OUR_TITLE = "Agents' window - ";
/** They go by where the keys are, whoever sent them there. Others can send them back. */
const FOLLOW = ['Openbox', 'Xfwm4'];

/**
 * On each window that takes no keys, with the ID of the helper that did that, and whether it was over all others before.
 * Another helper ends it when that one is gone.
 */
const CLOSED = '_TABCTL_CLOSED';
/** On each window of the agents', for the next helper: whether it is `known`, and whether it was `left` (`Before`). */
const AGENTS = '_TABCTL_AGENTS';
/** On each window where Chrome is led to believe that it has the keyboard, with the ID of the helper that did that. */
const LED = '_TABCTL_LED';
/** The same on each of them that is hidden, and Chrome does not know that. */
const VEILED = '_TABCTL_VEILED';
/** On the root window, for the next helper: what was told last of where the person was. */
const PERSONS = '_TABCTL_PERSONS';
const NAME = '_NET_WM_NAME';
const PROCESS = '_NET_WM_PID';
const ROLE = 'WM_WINDOW_ROLE';
const HINTS = 'WM_HINTS';
const KIND = '_NET_WM_WINDOW_TYPE';
const STATE = '_NET_WM_STATE';
const WM_STATE = 'WM_STATE';
const ICONIC = 3;
const URGENT = 256;
const DESK = '_NET_WM_DESKTOP';
const SHOWN_DESK = '_NET_CURRENT_DESKTOP';
/** The lowest first. Xfwm4 leaves a window out of the first one if it is the only one. */
const LISTS = ['_NET_CLIENT_LIST_STACKING', '_NET_CLIENT_LIST'];
const [ABOVE, BELOW] = ['_NET_WM_STATE_ABOVE', '_NET_WM_STATE_BELOW'];
const [CALLS, HIDDEN] = ['_NET_WM_STATE_DEMANDS_ATTENTION', '_NET_WM_STATE_HIDDEN'];

interface Known {
  /** Chrome has tabs there. */
  readonly isOurs: boolean;
  takesKeys: boolean;
  look: Look;
}

export class Helper {
  readonly #x: Screen;
  readonly #around: Around;
  readonly #manager: string;
  /** Only when nothing is on its way anybody can tell what is right as it is. So it comes then. */
  #core: Front | undefined;
  /** The last question to the window manager before that. Has nothing happened since? */
  #first = FIRST;
  #isQuiet = true;
  /** From before it was there. */
  readonly #lines: string[] = [];

  // All that is known of the screen is as it was at the last event that was heard, though more may have happened since.
  readonly #known = new Map<Win, Known>();
  readonly #lists = new Map<string, readonly Win[]>();
  #all: readonly Win[] = [];
  /** The desktop that is shown, and how often that changed. */
  #desk: number | undefined;
  #turns = 0;
  #seen: Windows;
  #isStale = true;
  /** These changed, and what they hold is from a later change that is yet to be heard. */
  readonly #unread = new Set<string>();
  /** Answers that came meanwhile. Whoever gets one goes by what the screen looked like then. */
  readonly #answers: number[] = [];
  #front: Win;
  /** That one lost the keyboard. The server says in one go which window has it now, if one has. */
  #left: Win | undefined;
  /** It has the keyboard already, and the window manager is about to put it into its list. */
  #early: Win = NONE;
  /** New ones that do not say yet what they are. */
  readonly #unborn = new Set<Win>();
  /** Those that are open. The next click ends one, and goes nowhere else. */
  readonly #menus = new Set<Win>();

  /** Chrome is led to believe that these have the keyboard. */
  readonly #believed = new Set<Win>();
  /**
   * They are hidden, and Chrome does not know that. False: it can know it again, but the window manager can have been about to
   * show the window just when that was written.
   */
  readonly #veiled = new Map<Win, boolean>();
  /** Those that take no keys and stay under all others, and whether each was over them. */
  readonly #sunk = new Map<Win, boolean>();
  /** What was written on each before the window manager had it, and it can have read it before that. */
  readonly #written = new Map<Win, Map<string, boolean>>();
  /** When somebody who was asked is stuck. */
  readonly #limits = new Map<number, number>();
  /** In the words of the extension. */
  #windows: readonly SeenWindow[] = [];
  get #used(): readonly number[] {
    return this.#windows.flatMap(({ window, use }) => (use === 'front' ? [window] : []));
  }
  /** The window of the agents is about to open. */
  #isOpening = false;

  constructor(x: Screen, around: Around) {
    [this.#x, this.#around, this.#manager] = [x, around, x.managerName()];
    this.#desk = this.#askDesk();
    for (const name of LISTS) this.#lists.set(name, this.#askList(name));
    this.#seen = { desk: this.#desk, turns: 0, all: [], agents: [] };
    // One that was killed could not put back what it had done.
    const isLeft = (win: Win, mark: string): boolean => {
      const [id] = x.numbers(win, mark);
      return id !== undefined && !around.isRunning(id);
    };
    for (const win of this.#list()) {
      if (isLeft(win, VEILED)) this.#unveils(win);
      if (isLeft(win, LED)) this.#doubts(win);
      if (!isLeft(win, CLOSED)) continue;
      this.#sunk.set(win, x.numbers(win, CLOSED)[1] === 1);
      // What was away stays so.
      if (x.numbers(win, AGENTS)[0] === 0) continue;
      this.#rises(win);
      this.#renews(win);
    }
    for (const win of x.shown()) this.#hears({ is: 'shown', win });
    this.#look();
    this.#front = x.focused() ?? NONE;
    this.#asksFirst();
  }
  #asksFirst(): void {
    this.#isQuiet = true;
    this.#carriesOut({ do: 'pass', round: ++this.#first, by: 'manager' });
  }
  #begins(): void {
    const { all } = this.#seen;
    const marked = (at: number): readonly Win[] =>
      all.flatMap(({ win }) => (this.#x.numbers(win, AGENTS)[at] === 1 ? [win] : []));
    const persons = this.#x.numbers(this.#x.root, PERSONS) as Win[];
    const before: Before = {
      persons: persons.filter((win) => all.some((look) => look.win === win)),
      known: marked(0),
      left: marked(1),
    };
    this.#core = new Front(this.#front, this.#seen, mannerOf(this.#manager), before);
    this.#around.says('ready');
    this.#step({ on: 'windows', ...this.#seen });
    for (const win of this.#unborn) this.#isBorn(win);
    for (const line of this.#lines.splice(0)) this.reads(line);
  }

  /** Takes in all that happened. After so many ms at the latest it has to look again, or never. */
  looks(): number | undefined {
    for (;;) {
      this.#takesIn();
      this.#sees();
      // Without a message: the keys go to nobody, or to something that is no window of an app.
      const now = this.#x.focused() ?? NONE;
      if (this.#x.hasMore()) continue;
      if (now !== this.#front && (now === NONE || this.#isApp(now))) this.#tells({ on: 'front', win: now });
      for (const [round, at] of this.#limits) if (at <= this.#x.now()) this.#passes(round);
      if (this.#x.hasMore()) continue;
      const next = Math.min(...this.#limits.values());
      return next === Infinity ? undefined : Math.max(0, Math.ceil(next - this.#x.now()));
    }
  }
  #takesIn(): void {
    for (const event of this.#x.events()) {
      if (event.is !== 'focus') this.#hasLeft();
      this.#hears(event);
    }
    this.#hasLeft();
  }
  /** Chrome knows of both windows by now. What it is led to believe next comes after that. */
  #hasLeft(): void {
    const win = this.#left;
    this.#left = undefined;
    if (win === undefined) return;
    if (win === this.#front) this.#tells({ on: 'front', win: NONE });
    if (this.#believed.has(win)) this.#tells({ on: 'doubted', win });
  }
  reads(line: string): void {
    // What Chrome says of a window comes after that window.
    this.#takesIn();
    if (!this.#core) return void this.#lines.push(line);
    const said = JSON.parse(line) as FrontNews;
    switch (said.on) {
      case 'uses': {
        const wereUsed = this.#used;
        [this.#windows, this.#isOpening] = [said.windows, said.isOpening];
        this.#tellsWindows(said.id);
        // One that is open can be of a page that came in front since.
        if (this.#menus.size > 0 && this.#used.some((window) => !wereUsed.includes(window)))
          this.#tells({ on: 'shown' });
        return;
      }
      case 'newWindow':
      case 'caused': {
        const { window, at, last, ...is } = said;
        return this.#tells({
          ...is,
          window: window as WindowId,
          at: this.#x.stampOf(at),
          last: this.#inputOf(last),
        });
      }
      case 'passed':
        return this.#tells({ on: 'passed', round: said.round, last: this.#inputOf(said.last) });
    }
  }
  /** By the clock of the server. */
  #inputOf(last: SeenInput | null): LastInput | undefined {
    if (!last) return undefined;
    const stampOf = (moment: number | null): number | undefined =>
      moment === null ? undefined : this.#x.stampOf(moment);
    const seenIn = last.seenIn.map(({ window, until }) => ({ window: window as WindowId, until: stampOf(until) }));
    return { since: stampOf(last.since), seenIn };
  }
  ends(): void {
    for (const win of this.#believed) this.#doubts(win);
    for (const win of this.#sunk.keys()) {
      this.#rises(win);
      // Now it is one like all others, and does not come over them for that.
      if (this.#seen.agents.includes(win)) this.#x.lower(win);
    }
    // The person can be there and leave its desktop before the next helper comes.
    for (const win of this.#seen.agents) this.#x.write(win, AGENTS, [this.#x.numbers(win, AGENTS)[0] ?? 0, 1]);
    this.#x.remove(this.#x.root, PERSONS);
    this.#x.finish();
  }

  // ---- the screen

  #askDesk = (): number | undefined => this.#x.numbers(this.#x.root, SHOWN_DESK)[0];
  #askList = (name: string): readonly Win[] => this.#x.numbers(this.#x.root, name) as Win[];
  #list = (): readonly Win[] => [...new Set([...this.#lists.values()].flat())];
  #isBrowsers = (win: Win): boolean => this.#x.numbers(win, PROCESS)[0] === this.#around.browser;
  /** Its other ones have no tabs. */
  #isOurs = (win: Win): boolean => this.#isBrowsers(win) && ['browser', 'pop-up'].includes(this.#x.text(win, ROLE));
  #know(win: Win): Known {
    const found = this.#known.get(win);
    if (found) return found;
    this.#x.listen(win);
    const [flags = 0, input] = this.#x.numbers(win, HINTS);
    const saysNo = (flags & 1) === 1 && input === 0 && !this.#x.names(win, 'WM_PROTOCOLS').includes('WM_TAKE_FOCUS');
    const isNoApp = this.#isOneOf(win, 'DOCK', 'NOTIFICATION');
    const takesKeys = !isNoApp && (!saysNo || this.#x.numbers(win, CLOSED).length > 0);
    const isOurs = this.#isOurs(win);
    const [app] = this.#x.numbers(win, PROCESS);
    const isQuiet = this.#x.numbers(win, '_NET_WM_USER_TIME')[0] === 0;
    const look = { win, app, isChrome: isOurs, isQuiet, desk: this.#deskOf(win), ...this.#stateOf(win) };
    const one = { isOurs, takesKeys, look };
    this.#known.set(win, one);
    return one;
  }
  #isOneOf(win: Win, ...kinds: readonly string[]): boolean {
    return this.#x.names(win, KIND).some((kind) => kinds.includes(kind.slice(KIND.length + 1)));
  }
  #deskOf(win: Win): number | undefined {
    const [desk = this.#x.EVERY_DESK] = this.#x.numbers(win, DESK);
    return desk === this.#x.EVERY_DESK ? undefined : desk;
  }
  #stateOf(win: Win): Pick<Look, 'isHidden' | 'isFull' | 'layer' | 'calls'> {
    const states = this.#x.names(win, STATE);
    const has = (state: string): boolean => states.includes(`${STATE}_${state}`);
    return {
      isHidden: (has('HIDDEN') && !has('SHADED')) || this.#veiled.get(win) === true,
      isFull: has('FULLSCREEN'),
      layer: has('ABOVE') ? 'over' : has('BELOW') ? 'under' : undefined,
      calls: has('DEMANDS_ATTENTION'),
    };
  }
  /** What stands there. Nothing if that is from a later change: it is heard in its turn. */
  #now<T>(win: Win, name: string, read: () => T): T | undefined {
    const found = read();
    if (!this.#x.willChange(win, name)) return found;
    this.#unread.add(`${win} ${name}`);
    return undefined;
  }
  #looksAgain(win: Win, one: Known): void {
    one.look = { ...one.look, ...this.#now(win, STATE, () => this.#stateOf(win)) };
  }
  #look(): FrontEvent | undefined {
    this.#isStale = false;
    this.#all = this.#list();
    if (!this.#all.includes(this.#early) && this.#x.isManaged(this.#early)) this.#all = [...this.#all, this.#early];
    for (const win of this.#known.keys()) if (!this.#all.includes(win)) this.#known.delete(win);
    const apps = this.#all.filter((win) => this.#know(win).takesKeys);
    const isAgents = (win: Win): boolean =>
      this.#x.numbers(win, AGENTS).length > 0 || this.#x.text(win, NAME).startsWith(OUR_TITLE);
    const agents = apps.filter((win) => this.#know(win).isOurs && isAgents(win));
    const all = apps.map((win) => this.#know(win).look);
    const now = { desk: this.#desk, turns: this.#turns, all, agents };
    if (JSON.stringify(now) === JSON.stringify(this.#seen)) return undefined;
    this.#seen = now;
    return { on: 'windows', ...now };
  }
  #sees(): void {
    const news = this.#isStale && this.#look();
    if (news) this.#step(news);
  }
  /** Nothing if the window is none of an app. Window managers have some of their own. */
  #isApp(win: Win): boolean {
    if (!this.#all.includes(win)) [this.#early, this.#isStale] = [win, true];
    this.#sees();
    if (!this.#all.includes(win)) return false;
    this.#isStale ||= !this.#know(win).takesKeys;
    this.#know(win).takesKeys = true;
    return true;
  }

  // ---- what happens

  /** The core knows of a window before it hears anything else about it. */
  #tells(event: FrontEvent): void {
    this.#sees();
    if (event.on === 'front') this.#front = event.win;
    this.#step(event);
  }
  #step(event: FrontEvent): void {
    this.#isQuiet = false;
    for (const order of this.#core?.step(event) ?? []) this.#carriesOut(order);
  }
  #passes(round: number): void {
    if (this.#unread.size > 0) return void this.#answers.push(round);
    this.#limits.delete(round);
    if (this.#core) return this.#tells({ on: 'passed', round });
    this.#sees();
    if (this.#isQuiet || this.#first === FIRST + MOST_FIRST) this.#begins();
    else this.#asksFirst();
  }
  #tellsWindows(id?: number): void {
    const ours = this.#all
      .filter((win) => this.#know(win).isOurs)
      .map((win) => [win, this.#x.text(win, NAME)] as const);
    // The name of the browser follows, but not on all of them.
    const isOn = (title: string, name: string): boolean => name === title || name.startsWith(`${title} - `);
    const windows = this.#windows.map(({ window, title, ...rest }) => {
      const titled = ours.flatMap(([win, name]) => (isOn(title, name) ? [win] : []));
      return { ...rest, window: window as WindowId, titled };
    });
    this.#tells({ on: 'uses', windows, isOpening: this.#isOpening, id });
  }

  #hears(event: ScreenEvent): void {
    switch (event.is) {
      case 'made':
        // It can get the keyboard before it is in any list, and nobody tells of what was before we listened.
        this.#x.listen(event.win);
        this.#isBorn(event.win);
        return this.#x.focused() === event.win ? this.#hears({ is: 'focus', win: event.win }) : undefined;
      case 'shown': {
        const isTheirs = this.#used.length > 0 && this.#isBrowsers(event.win);
        if (this.#isOneOf(event.win, 'MENU', 'POPUP_MENU', 'DROPDOWN_MENU', 'COMBO')) this.#menus.add(event.win);
        return isTheirs && this.#isOneOf(event.win, 'MENU', 'NOTIFICATION') ? this.#tells({ on: 'shown' }) : undefined;
      }
      case 'hidden':
        return void this.#menus.delete(event.win);
      case 'focus':
        this.#isShown(event.win);
        if (this.#isApp(event.win)) this.#tells({ on: 'front', win: event.win });
        return this.#hasLeft();
      case 'unmapped':
        if (this.#believed.has(event.win)) this.#x.repeat(event.win);
        this.#left = event.win;
        return this.#all.includes(event.win) ? this.#tells({ on: 'gone', win: event.win }) : undefined;
      case 'left':
        return void (this.#left = event.win);
      case 'lifted':
        return this.#tells({ on: 'lifted', win: event.win });
      case 'wants': {
        const { win, stamp } = event;
        if (event.isOwn) return undefined;
        if (event.isByPerson) return this.#tells({ on: 'chose', win, at: undefined });
        return this.#tells({ on: 'asked', win, at: this.#x.hearsPresses ? stamp : undefined });
      }
      case 'grab':
        return this.#tells({ on: 'acted', at: this.#x.clock(), isPick: event.isOver });
      case 'press': {
        const at = event.stamp;
        const win = this.#menus.size > 0 ? undefined : this.#x.under(this.#all);
        const look = this.#seen.all.find((one) => one.win === win);
        if (win !== NONE && !look) this.#tells({ on: 'acted', at, isPick: false });
        const isSeen = look && !look.isHidden && (look.desk ?? this.#desk) === this.#desk;
        return isSeen || win === NONE ? this.#tells({ on: 'chose', win: win!, at }) : undefined;
      }
      case 'passed':
        return this.#passes(event.round);
      case 'changed':
        return this.#changes(event);
    }
  }
  /** Chrome says what a window is before the window manager gets it. */
  #isBorn(win: Win): void {
    const isManaged = this.#x.isManaged(win);
    if (!isManaged && (!this.#core || !this.#x.text(win, ROLE))) return void this.#unborn.add(win);
    this.#unborn.delete(win);
    if (!this.#isOurs(win)) return;
    this.#tells({ on: 'made', win, isPopup: this.#x.text(win, ROLE) === 'pop-up' });
    if (isManaged) this.#tells({ on: 'came', win });
  }
  #changes(event: Change): void {
    const { win, name } = event;
    this.#unread.delete(`${win} ${name}`);
    if (this.#unborn.has(win)) this.#isBorn(win);
    if (this.#sunk.has(win) && this.#hasRisen(event)) this.#staysUnder(win);
    // Chrome changes other hints of its windows, and can put back what it read before.
    if (name === HINTS && this.#isWrong(win)) {
      this.#setsInput(win, !this.#sunk.has(win));
      if (win === this.#x.focused()) this.#hasMissed(win);
    }
    // The window manager can write that a window is hidden before it writes that it is iconic.
    const isUnveiled = name === WM_STATE && this.#x.numbers(win, WM_STATE)[0] !== ICONIC && this.#veiled.has(win);
    if (isUnveiled) this.#unveils(win);
    const one = this.#known.get(win);
    if (one && [STATE, WM_STATE].includes(name)) this.#looksAgain(win, one);
    if (one && name === DESK) one.look = { ...one.look, ...this.#now(win, name, () => ({ desk: this.#deskOf(win) })) };
    if (name === WM_STATE) {
      this.#saysAgain(win);
      this.#tells({ on: 'came', win });
    }
    if (name === SHOWN_DESK) {
      this.#desk = this.#now(win, name, this.#askDesk) ?? this.#desk;
      this.#turns++;
    }
    const list = LISTS.includes(name) && this.#now(win, name, () => this.#askList(name));
    if (list) this.#lists.set(name, list);
    this.#isStale = true;
    if (this.#unread.size === 0) for (const round of this.#answers.splice(0)) this.#passes(round);
    if (!one?.isOurs) return;
    // The window manager writes all of it anew whenever something of it changes. If it shows the window right after that,
    // only Chrome can have seen that it was hidden.
    const isHidden = name === STATE && this.#x.names(win, STATE).includes(HIDDEN);
    if (isUnveiled || (isHidden && this.#believed.has(win))) this.#tellsAgain(win);
    if (name === NAME && this.#windows.length > 0) this.#tellsWindows();
  }
  /** It got the keyboard when it said that it takes none. A window manager can take no notice of that. */
  #hasMissed(win: Win): void {
    if (!FOLLOW.includes(this.#manager)) return this.#renews(win);
    for (const to of [NONE, win]) this.#x.focus(to);
  }
  /** Chrome takes a window for one without the keyboard as soon as it is hidden, and it would not hear the truth as news. */
  #tellsAgain(win: Win): void {
    this.#x.repeat(win);
    if (this.#believed.has(win)) this.#tells({ on: 'doubted', win });
  }
  /** What it says of the keyboard is from before we changed that. And one that is out of the way asks nobody to look. */
  #isWrong(win: Win): boolean {
    const isDeaf = this.#x.numbers(win, HINTS)[1] === 0;
    if (this.#sunk.has(win)) return !isDeaf || ((this.#x.numbers(win, HINTS)[0] ?? 0) & URGENT) > 0;
    return isDeaf && this.#known.get(win)?.isOurs === true && this.#x.numbers(win, CLOSED).length === 0;
  }
  /** Chrome writes the state of a window anew when it shows it. */
  #hasRisen({ win, name }: Change): boolean {
    const states = name === STATE ? this.#x.names(win, STATE) : [BELOW];
    return !states.includes(BELOW) || states.includes(ABOVE);
  }
  /** The window manager has it now, and nobody can tell whether it read a state before or after we changed that. */
  #saysAgain(win: Win): void {
    for (const [state, isOn] of this.#written.get(win) ?? []) this.#x.setState(win, state, isOn);
    this.#written.delete(win);
  }

  // ---- what the core says

  #carriesOut(order: FrontOrder): void {
    switch (order.do) {
      case 'hold':
      case 'sink':
        this.#staysUnder(order.win);
        this.#setsInput(order.win, false);
        if (order.do === 'hold') return undefined;
        this.#setsState(order.win, CALLS, false);
        // The person can have put windows of theirs there.
        return this.#x.lower(order.win);
      case 'rise':
        return this.#rises(order.win);
      case 'believe':
        return this.#believes(order.win);
      case 'doubt':
        return this.#doubts(order.win);
      case 'learn':
        return this.#x.repeat(order.win);
      case 'activate':
        return this.#x.activate(order.win);
      case 'use':
        return this.#uses(order.win);
      case 'before':
        return this.#x.putUnder(order.win, order.next);
      case 'renew':
        return this.#renews(order.win, order.under);
      case 'hide':
        return this.#x.minimise(order.win);
      case 'send':
        return this.#x.moveTo(order.win, order.desk);
      case 'call':
      case 'calm':
        return this.#setsState(order.win, CALLS, order.do === 'call');
      case 'go':
        return this.#x.showDesk(order.desk);
      case 'mark':
        return this.#x.write(order.win, AGENTS, [Number(order.isKnown), Number(order.isLeft)]);
      case 'raise':
        return this.#x.putOver(order.win, order.over);
      case 'lower':
        return order.under === undefined ? this.#x.lower(order.win) : this.#x.putUnder(order.win, order.under);
      case 'pass': {
        const { round, by } = order;
        if (by === 'extension') return this.#around.says(`asks ${round} ${order.window ?? ''}`);
        const chrome = this.#all.find((win) => this.#know(win).isOurs);
        this.#limits.set(round, this.#x.now() + (by === 'chrome' && !chrome ? 0 : STUCK_MS));
        if (by === 'manager') return this.#x.askManager(round);
        return chrome && this.#x.askWindow(chrome, round);
      }
      case 'ready':
        return this.#around.says(`done ${order.id}`);
      case 'stay':
        return this.#around.says(`needed ${order.isNeeded}`);
      case 'tell': {
        const { persons, windows, here, led } = order;
        this.#x.write(this.#x.root, PERSONS, persons);
        return this.#around.says(`persons ${JSON.stringify({ windows, here, led })}`);
      }
    }
  }
  #setsInput(win: Win, accepts: boolean): void {
    const [flags = 0, , ...rest] = this.#x.numbers(win, HINTS);
    if (accepts) this.#x.remove(win, CLOSED);
    else this.#x.write(win, CLOSED, [this.#around.own, Number(this.#sunk.get(win))]);
    const all = accepts ? flags | 1 : (flags | 1) & ~URGENT;
    this.#x.write(win, HINTS, [all, accepts ? 1 : 0, ...Array.from({ length: 7 }, (_, i) => rest[i] ?? 0)]);
  }
  /** Once the window manager has it, only it changes that. */
  #setsState(win: Win, state: string, isOn: boolean): void {
    const written = this.#written.get(win) ?? new Map<string, boolean>();
    written.delete(state);
    if (this.#x.isManaged(win)) return this.#x.setState(win, state, isOn);
    const others = this.#x.names(win, STATE).filter((one) => one !== state);
    this.#x.write(win, STATE, isOn ? [...others, state] : others);
    this.#written.set(win, written.set(state, isOn));
  }
  #staysUnder(win: Win): void {
    const isOver = this.#x.names(win, STATE).includes(ABOVE);
    // An app says on a new one that it is to stay there. From one that is out of the way already, Chrome lifts it for a moment.
    const isMeant = !this.#sunk.has(win) || !this.#x.isManaged(win);
    this.#sunk.set(win, (isOver && isMeant) || this.#sunk.get(win) === true);
    if (isOver) this.#setsState(win, ABOVE, false);
    this.#setsState(win, BELOW, true);
  }
  #rises(win: Win): void {
    const wasOver = this.#sunk.get(win);
    this.#sunk.delete(win);
    this.#setsInput(win, true);
    this.#setsState(win, BELOW, false);
    if (wasOver) this.#setsState(win, ABOVE, true);
  }
  #believes(win: Win): void {
    this.#believed.add(win);
    this.#x.write(win, LED, [this.#around.own]);
    const states = this.#x.names(win, STATE);
    // Chrome shows nothing in a window that it knows to be hidden, and such a one cannot have the keyboard.
    if (states.includes(HIDDEN)) {
      const others = states.filter((one) => one !== HIDDEN);
      this.#veiled.set(win, true);
      this.#x.write(win, VEILED, [this.#around.own]);
      this.#x.write(win, STATE, others);
    }
    this.#x.pretend(win, true);
  }
  #doubts(win: Win): void {
    this.#believed.delete(win);
    this.#x.remove(win, LED);
    if (!this.#veiled.get(win)) return this.#x.pretend(win, false);
    this.#unveils(win);
    this.#x.repeat(win);
  }
  /** A window manager shows a hidden one before that gets the keyboard, and can hide it with its desktop right after that. */
  #isShown(win: Win): void {
    const one = this.#known.get(win);
    if (!one || !this.#veiled.delete(win)) return;
    this.#x.remove(win, VEILED);
    this.#looksAgain(win, one);
    this.#isStale = true;
    this.#tellsAgain(win);
  }
  #unveils(win: Win): void {
    this.#x.remove(win, VEILED);
    const states = this.#x.names(win, STATE);
    const others = states.filter((one) => one !== HIDDEN);
    // It can be there again by now.
    if (this.#x.numbers(win, WM_STATE)[0] === ICONIC) {
      this.#veiled.set(win, false);
      this.#x.write(win, STATE, [...others, HIDDEN]);
    } else {
      this.#veiled.delete(win);
      if (others.length < states.length) this.#x.write(win, STATE, others);
    }
  }
  /**
   * KWin leaves one that took no keys when it came out of Alt+Tab, and one that takes none any more stays there, until it
   * changes its desktop. Then KWin also puts it where a new one comes.
   */
  #renews(win: Win, under?: Win): void {
    if (this.#manager !== 'KWin') return;
    const [desk = this.#x.EVERY_DESK] = this.#x.numbers(win, DESK);
    if (under !== undefined) this.#x.setState(under, ABOVE, true);
    this.#x.moveTo(win, desk === this.#x.EVERY_DESK ? this.#desk : undefined);
    this.#x.moveTo(win, desk);
    if (under !== undefined) this.#x.setState(under, ABOVE, false);
    if (this.#sunk.has(win)) this.#x.lower(win);
  }
  /** Now it is the one used last on its desktop, for the window manager. */
  #uses(win: Win): void {
    if (win === NONE) return this.#x.focus(NONE);
    const { desk = this.#desk, calls } = this.#know(win).look;
    if (desk === this.#desk) return FOLLOW.includes(this.#manager) ? this.#x.focus(win) : this.#x.activate(win);
    // For Openbox that is one that began to ask for attention on another desktop. Others would show it.
    if (this.#manager === 'Openbox') for (const isOn of [!calls, calls]) this.#setsState(win, CALLS, isOn);
  }
}
