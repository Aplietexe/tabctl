// An imitation of Chrome on X11: its windows and tabs, when it wants a window in front, and what an extension sees of all
// that. The real one was watched for each of these (SPEC-EXTENDED.md).
import { NONE, type Win } from '../../src/core/names.ts';
import { KIND } from './browser-acts.ts';
import { happens } from './chrome-api.ts';
import type { Act } from './window-acts.ts';
import { BROWSER_APP } from './window-manager.ts';
import {
  type AppEvent,
  DESK,
  EVERY_DESK,
  HINTS,
  ROOT,
  type Server,
  SHOWN_DESK,
  STATE,
  URGENT,
  USER_TIME,
  type Value,
} from './x11-imitation.ts';

export interface Tab {
  readonly id: number;
  window: Window;
  title: string;
  readonly url: string;
  /** The page fills all of its tab. */
  isFull: boolean;
  /** From which it came. Of a page's own ones and of a link of another app that is the one that was in front. */
  opener: Tab | undefined;
  /** The last one that its page opened and knows. */
  opened: Tab | undefined;
  /** The one whose page opened it. `isApart`: its own page knows nothing of that one. */
  readonly maker: Tab | undefined;
  readonly isApart: boolean;
  /**
   * The browser asks over the page whether it may do something, and that has the keyboard inside of the window, until the window
   * or the page gets it anew.
   */
  isAsking: boolean;
  /** Because of whom it asks that. Nobody answers. */
  asker: Who | undefined;
  /** Until somebody answers, nothing happens in the page: it asks whether it may be left, or it shows a message. */
  waits: 'leaves' | 'message' | undefined;
  /** Because of whom that is there. */
  waiter: Who;
}
export interface Window {
  readonly id: number;
  readonly win: Win;
  readonly kind: 'normal' | 'popup';
  /** Of a private session. The extension sees nothing of it, and no link of another app goes there. */
  readonly isSecret: boolean;
  tabs: readonly Tab[];
  /** The tab in front. */
  front: Tab;
  /** It heard last that this one got the keyboard, and it was not hidden since. */
  hasKeys: boolean;
  /** What it made of that. It takes no note when the window is hidden, and then it is no news that it has the keyboard again. */
  believes: boolean;
  /** So what is typed goes to its page. That ends when it is minimised. */
  isActive: boolean;
  /** Its frame looks as if it had the keyboard, since the browser heard so and until it loses it or is minimised. */
  isPainted: boolean;
  /**
   * For the browser it is in use: since it got the keyboard or the browser itself brought it up, and until it loses the
   * keyboard. Only one that was not in use before counts as the last one then, and only that is told.
   */
  isInUse: boolean;
  isHidden: boolean;
  /** It wants somebody to look there, until the window gets the keyboard. */
  isUrgent: boolean;
  /**
   * What inside of it has the keyboard, or gets it back when the window does. If that is `late` or `first`, the page gets it
   * only after the window: it is another one than the last time and nobody has pressed there since, or this is the first
   * time and no page opened the window. If it is `window` the page does not get it, and what is typed is lost, until somebody
   * presses there. If it is `refused` that ends also when the window loses the keyboard once more.
   */
  inside: 'page' | 'message' | 'late' | 'first' | 'window' | 'refused';
}
type Inside = Readonly<Record<Window['inside'], Window['inside']>>;
/** Once the window got the keyboard while a page of another one asked whether it may be left. */
const AFTER_REFUSAL: Inside = {
  page: 'late',
  late: 'late',
  first: 'window',
  window: 'window',
  refused: 'refused',
  message: 'message',
};
/** Once a message was shown while the window did not have the keyboard and was not the last one either. */
const AFTER_MESSAGE: Inside = {
  page: 'window',
  late: 'page',
  first: 'first',
  window: 'window',
  refused: 'window',
  message: 'message',
};
/** Because of whom something happens. */
export type Who = 'person' | 'agent';
/** What the page does when somebody pressed there. */
export const REACTIONS = [
  'nothing',
  // The page that opened this one comes in front, wherever it is.
  'back',
  // The tab or popup that the page opened last does.
  'again',
  // What was pressed is a link to a new tab, and the page there knows nothing of this one.
  'link',
  // A tab that the page opens behind it.
  'behind',
  // It fills its tab, or not any more.
  'fills',
  'message',
  'tab',
  'window',
  'leaves',
  'question',
  'menu',
  'title',
] as const;
export type Reaction = (typeof REACTIONS)[number];
/** What becomes of a click of the person: the page does something, or they answer what it asks or shows. */
export type Click = Reaction | 'answers';
/** A screen on which no agent is. All that is not because of one happens there too. */
export interface Mirror {
  /** The first one is for the X server of this screen. */
  both(here: () => void, there: Act): void;
  /** The window with the keyboard goes over all others while the browser shows one that is not to be in front. */
  pins(here: () => void, isOn: boolean): void;
  /** This one asked for attention, until the browser heard that it has the keyboard, or that nobody has to look there. */
  finds(here: () => void, win: Win): void;
  /**
   * There a link of another app can open in another window, and so can a tab that a popup opens (`by`). The returned one is
   * for when the browser wants that window in front.
   */
  opensLink(by?: Tab): (here: () => void, there: Win) => void;
  /** If this one has the keyboard, that is as if it came in use only now. `isHeard`: the browser says so. */
  counts(win: Win, isHeard: boolean): void;
}
interface Opening {
  readonly who: Who;
  /** The page that opens it. */
  readonly by?: Tab | undefined;
  /** Of another app. */
  readonly isLink?: boolean | undefined;
  readonly url?: string | undefined;
  readonly isBehind?: boolean | undefined;
  /** The new page knows nothing of the one that opens it. */
  readonly isApart?: boolean | undefined;
  readonly isSecret?: boolean | undefined;
  /** This one goes into the new window. */
  readonly tab?: Tab | undefined;
}

/** Of a command: a press, a key, or a script that may do what needs one. */
interface Params {
  readonly type?: string;
  readonly key?: string;
  readonly userGesture?: boolean;
}

const NOBODY = -1;
export const BROWSER = 77;
const PROCESS = '_NET_WM_PID';
const NAME = '_NET_WM_NAME';
const [QUESTION, ANSWERED] = ['Page.javascriptDialogOpening', 'Page.javascriptDialogClosed'];
/** What the debugger says to a command, if that matters here. */
const ANSWERS: { readonly [command: string]: object } = {
  'Target.getTargetInfo': { targetInfo: { targetId: 'target' } },
};

/** One for all browsers: the extension never sees the same number twice. */
let next = 1000;

export class Browser {
  windows: readonly Window[] = [];
  /** What the page does at the next press of an agent there, and what becomes of the next click of the person anywhere. */
  readonly reactions = new Map<Tab, Reaction>();
  reaction: Click = 'nothing';
  readonly #server: Server;
  readonly #mirror: Mirror;
  /** The one that came in use last is the first, and new ones are at the end. A link of another app goes to the first one. */
  #last: readonly Window[] = [];
  /** The extension was told last that this window has the keyboard. */
  #told = NOBODY;
  #menu: { readonly win: Win; readonly of: Window } | undefined;
  #theirMenu: Win = NONE;
  #pinned: Window | undefined;
  /** It was over all others already, so it stays there. */
  #wasOver = false;
  readonly #heard: (AppEvent & { readonly reaction: Click })[] = [];
  readonly #tasks: (() => void)[] = [];
  /** New pages, which start in processes of their own, so at any time. */
  readonly #starts: (() => void)[] = [];
  /** What takes it longer than all others need to come to rest. */
  readonly #slowTasks: (() => void)[] = [];
  /** To the X server, one after the other. */
  readonly #sends: (() => void)[] = [];
  /** Those of them that show a new window. */
  readonly #shows = new WeakSet<() => void>();
  /** To the extension, in this order. */
  readonly #tells: (() => void)[] = [];
  readonly #stored: Record<string, unknown> = {};
  /** What these pages do as soon as somebody has answered. */
  readonly #held = new Map<Tab, readonly (() => void)[]>();
  /** The extension is connected to these tabs. */
  readonly #attached = new Set<number>();
  #hasBar = false;

  constructor(server: Server, mirror: Mirror) {
    [this.#server, this.#mirror] = [server, mirror];
    server.toApps = (event) => void this.#heard.push({ ...event, reaction: this.reaction });
  }

  // ---- when it does what

  get isBusy(): boolean {
    return [this.#sends, this.#heard, this.#tasks, this.#starts, this.#slowTasks].some(({ length }) => length > 0);
  }
  /** `isTask`: what it does of its own comes first. */
  step(isTask: boolean): void {
    const send = this.#sends.shift();
    if (send) return send();
    const event = isTask && this.#tasks.length > 0 ? undefined : this.#heard.shift();
    if (event) return this.#hears(event, event.reaction);
    const task =
      this.#tasks.shift() ?? (this.#starts.length > 0 ? isTask && this.#starts.shift() : this.#slowTasks.shift());
    if (task) task();
  }
  /** It is about to show a new window. That takes it 10 ms and more, and mostly some 60. */
  get isShowing(): boolean {
    return this.#shows.has(this.#sends[0]!);
  }
  get hasNews(): boolean {
    return this.#tells.length > 0;
  }
  tellsExtension(): void {
    this.#tells.shift()?.();
  }
  does(task: () => void): void {
    this.#tasks.push(task);
  }
  #doesSlowly(task: () => void): void {
    this.#slowTasks.push(task);
  }
  /** Of all its windows it takes this one for the last one that was used. */
  get last(): Win {
    return this.#last[0]?.win ?? NONE;
  }
  /** The page that gets what the person types now, if one does. */
  get typed(): Tab | undefined {
    const window = this.windows.find(({ win }) => win === this.#server.focus);
    if (!window || !this.#hasPage(window) || this.#menu?.of === window || window.front.waits) return;
    return window.front;
  }
  /** As far as the browser knows, what is typed goes to the page there. */
  #hasPage = (window: Window): boolean =>
    window.isActive && window.inside === 'page' && !window.front.isAsking && !this.#isLeaving(window);
  /** The page does that. */
  closesMenu(tab: Tab): void {
    if (this.#menu?.of.front === tab) this.#endsMenu();
  }
  /** A menu takes their next click: they opened it, or it is in the window in which they are. */
  get hasTheirMenu(): boolean {
    const { menu, focus } = this.#server;
    return menu !== NONE && (menu === this.#theirMenu || focus === this.#menu?.of.win);
  }

  // ---- the keyboard

  #hears(event: AppEvent, reaction: Click): void {
    if (event.is === 'asked') return void this.#sends.push(event.answers);
    if (event.win === this.#menu?.win) return this.#endsMenu();
    const window = this.windows.find(({ win }) => win === event.win);
    if (!window) return;
    if (event.is === 'pressed') {
      this.#urges(window, false);
      if (reaction !== 'answers') return this.presses(window.front, reaction, 'person');
      return this.answers(window.tabs.find(({ waits }) => waits === 'leaves') ?? window.front, 'person');
    }
    if (event.is === 'changed') {
      const wasHidden = window.isHidden;
      window.isHidden = this.#server.states(window.win).includes('HIDDEN');
      if (window.isHidden === wasHidden) return;
      if (wasHidden) return this.#hasMessage(window);
      this.#endsQuestion(window);
      return this.#loses(window);
    }
    if (event.is === 'hidden') {
      window.hasKeys = false;
      return;
    }
    const hasKeys = event.is === 'focused';
    if (hasKeys === window.hasKeys) return;
    window.hasKeys = hasKeys;
    if (hasKeys) this.#isFound(window);
    if (hasKeys === window.believes) return;
    window.believes = hasKeys;
    if (hasKeys) return this.#activates(window);
    this.#loses(window);
    this.#canGet(window);
  }
  get #tabs(): readonly Tab[] {
    return this.windows.flatMap(({ tabs }) => tabs);
  }
  /** The window with a page that asks whether it may be left. That question has the keyboard inside of it, if it is active. */
  get #leaving(): Window | undefined {
    return this.#tabs.find(({ waits }) => waits === 'leaves')?.window;
  }
  #isLeaving = (window: Window): boolean => window === this.#leaving;
  /** Until that is answered no page gets the keyboard, and the browser wants no window. Whoever tries that is shown the question. */
  #canGet(window: Window): boolean {
    if (!this.#leaving) return true;
    this.does(() => this.#showsQuestion(window));
    return false;
  }
  #showsQuestion(from: Window): void {
    const asking = this.#leaving;
    if (!asking) return;
    if (asking !== from) {
      this.#urges(asking, true);
      this.#uses(asking);
    }
    asking.isActive = !asking.isHidden;
    this.#uses(asking);
  }
  #activates(window: Window): void {
    window.isPainted = true;
    if (window.isActive) return this.#uses(window);
    if (!this.#canGet(window)) {
      if (!this.#isLeaving(window)) window.inside = AFTER_REFUSAL[window.inside];
      else if (window.inside === 'late') window.inside = 'refused';
      return this.#uses(window);
    }
    if (window.inside === 'late' || window.inside === 'first') {
      this.#tellsKeys();
      window.inside = 'page';
    }
    window.isActive = true;
    this.#uses(window);
  }
  #loses(window: Window): void {
    const isPage = !window.front.isAsking && !this.#isLeaving(window) && window.inside === 'page';
    if (window.isActive && !isPage) this.#tellsKeys();
    if (window.isActive && window.inside === 'refused' && !this.#isLeaving(window)) window.inside = 'page';
    if (window.inside === 'message') window.inside = 'window';
    if (window.isPainted) window.isInUse = false;
    window.isActive = window.isPainted = false;
    window.front.isAsking = false;
    if (this.#menu?.of === window) this.#endsMenu();
  }
  /** The page has the keyboard again. */
  #endsQuestion(window: Window): void {
    if (!window.isActive || !window.front.isAsking) return;
    window.front.isAsking = false;
    this.#tellsKeys();
    this.#countsAnew(window, window.front.asker!);
  }
  /** When a question gets the keyboard or gives it back that is as if the window came in use only now. */
  #countsAnew(window: Window, who: Who): void {
    const isHeard = this.#told !== window.id && !window.isSecret;
    window.isInUse = false;
    this.#uses(window);
    if (who === 'person') this.#mirror.counts(window.win, isHeard);
  }
  #uses(window: Window): void {
    if (window.isInUse) return;
    window.isInUse = true;
    // A message that was there already gets the keyboard now.
    if (this.#last[0] !== window && window.front.waits === 'message') window.inside = 'message';
    this.#last = [window, ...this.#last.filter((one) => one !== window)];
    this.#tellsKeys(window);
  }
  /** Of a window that loses the keyboard to another app it says nothing. */
  #tellsKeys(window?: Window): void {
    const id = window?.id ?? NOBODY;
    if (id === this.#told) return;
    this.#told = id;
    this.#says('windows.onFocusChanged', window?.isSecret ? NOBODY : id);
  }
  /** For itself it is there from that moment on, whatever comes of that. */
  #comes(window: Window, who: Who): void {
    this.#uses(window);
    this.#wants(window, who);
  }
  /** It wants the window in front. */
  #wants(window: Window, who: Who, isPress = false): void {
    if (!this.#canGet(window)) return;
    this.#sends.push(() => {
      if (!this.windows.includes(window)) return;
      const asks = (): void => this.#server.asks(window.win, 'app');
      if (who === 'agent') asks();
      else this.#mirror.both(asks, ['asks', window.win]);
    });
    this.#comesBack(window, isPress);
  }
  /**
   * If it takes that one for the one with the keyboard anyway, its page gets that back at once, from a question or after the
   * window was minimised. While it is, only a press does that.
   */
  #comesBack(window: Window, isPress = false): void {
    if (!window.believes || (window.isHidden && !isPress)) return;
    this.#endsQuestion(window);
    this.#activates(window);
  }
  /**
   * A real click gives the window and its page the keyboard before the page hears of it. A press through the debugger wants the
   * window in front if the browser does not take it for the one with the keyboard.
   */
  presses(tab: Tab, reaction: Reaction, who: Who): void {
    const { window } = tab;
    // While a page asks whether it may be left, a real click does nothing in any other.
    if (!window.tabs.includes(tab) || tab.waits || (who === 'person' && this.#leaving)) return;
    if (window.front === tab) {
      if (who === 'person') this.#comesBack(window, true);
      else if (!window.isActive || window.isHidden || tab.isAsking) this.#wants(window, who, true);
      const { inside } = window;
      if (!this.#leaving && (inside === 'late' || inside === 'window' || inside === 'refused')) {
        if (window.isActive && inside !== 'late') this.#tellsKeys();
        window.inside = 'page';
      }
    }
    this.does(() => this.#reacts(tab, reaction, who));
  }
  /** The Tab key, and nothing in the page takes the keyboard. So it goes to what is around the page, and stays there. */
  goesOut(tab: Tab, who: Who): void {
    const { window } = tab;
    if (!window.tabs.includes(tab) || window.front !== tab || tab.waits || this.#leaving) return;
    if (!window.isActive || window.isHidden || tab.isAsking) this.#wants(window, who, true);
    window.inside = 'window';
  }
  /** A question about a page is there only while the page is in front, and comes again with it. */
  #asksAgain(tab: Tab): void {
    const { asker } = tab;
    if (asker) this.#doesSlowly(() => tab.window.front === tab && !tab.isAsking && this.#asks(tab, asker));
  }
  /** If the window has the keyboard, the question gets it. */
  #asks(tab: Tab, who: Who): void {
    const { window } = tab;
    if (!window.isActive || this.#leaving) return;
    tab.isAsking = true;
    this.#countsAnew(window, who);
  }
  /** Its page asks whether it may be left. */
  #asksToLeave(tab: Tab, who: Who): void {
    const { window } = tab;
    // Only one at a time.
    if (this.#leaving) return;
    this.#saysWaiting(tab, QUESTION, { type: 'beforeunload' });
    const isLate = window.front !== tab && !window.isActive;
    this.showsTab(tab);
    this.#comes(window, who);
    if (window.isActive) this.#countsAnew(window, who);
    [tab.waits, tab.waiter] = ['leaves', who];
    if (window.inside !== 'first') window.inside = isLate ? 'refused' : 'page';
    this.#showsQuestion(window);
  }
  /** Its page shows a message. */
  shows(tab: Tab, who: Who): void {
    if (tab.waits || this.#leaving) return;
    this.#saysWaiting(tab, QUESTION, { type: 'alert' });
    [tab.waits, tab.waiter] = ['message', who];
    this.#hasMessage(tab.window);
  }
  /** While the page can be seen its message can be too. Only in the window that was in use last it gets the keyboard. */
  #hasMessage(window: Window): void {
    const { waits, waiter } = window.front;
    if (waits !== 'message' || window.isHidden) return;
    if (this.#menu?.of === window) this.#endsMenu();
    if (this.#last[0] !== window) {
      if (!window.isActive) window.inside = AFTER_MESSAGE[window.inside];
      return;
    }
    this.#endsQuestion(window);
    window.inside = 'message';
    this.#tellsKeys();
    if (!window.isActive) this.#wants(window, waiter);
  }
  /** Only in that window the page gets it back. */
  #endsMessage({ window }: Tab, who: Who): void {
    const isLast = this.#last[0] === window;
    if (window.isActive && (isLast || window.inside === 'message')) this.#tellsKeys();
    if (isLast) window.inside = 'page';
    else if (window.inside === 'message') window.inside = 'window';
    if (isLast && !window.isActive) this.#wants(window, who);
  }
  /** Whoever answers. A page that asked whether it may be left stays. */
  answers(tab: Tab, who: Who): void {
    const { window, waits } = tab;
    if (!waits) return;
    tab.waits = undefined;
    this.#saysWaiting(tab, ANSWERED, { result: false });
    if (waits === 'message') {
      if (window.front === tab) this.#endsMessage(tab, who);
    } else {
      if (window.isActive) {
        this.#tellsKeys();
        window.front.isAsking = window.front.asker !== undefined;
      }
      if (!window.believes) {
        if (window.isActive && window.inside === 'page') window.inside = 'late';
        window.isActive = window.isInUse = false;
      }
    }
    for (const act of this.#held.get(tab) ?? []) this.does(act);
    this.#held.delete(tab);
  }
  #holds(tab: Tab, act: () => void): void {
    this.#held.set(tab, [...(this.#held.get(tab) ?? []), act]);
  }
  #saysWaiting({ id }: Tab, name: string, what: object): void {
    if (this.#attached.has(id)) this.#says('debugger.onEvent', { tabId: id }, name, what);
  }
  #reacts(tab: Tab, reaction: Reaction, who: Who): void {
    const { window, url } = tab;
    // The page of the extension does nothing of this.
    if (!window.tabs.includes(tab) || url.startsWith('chrome-extension:')) return;
    if (tab.waits) return this.#holds(tab, () => this.#reacts(tab, reaction, who));
    switch (reaction) {
      case 'nothing':
        return;
      case 'back':
      case 'again': {
        const back = tab.isApart ? undefined : tab.maker;
        const its = reaction === 'back' ? back : tab.opened;
        if (!its || !this.#tabs.includes(its)) return;
        this.showsTab(its);
        return this.#comes(its.window, who);
      }
      case 'link':
      case 'tab':
      case 'behind': {
        const its = this.#forTabs(window);
        if (!its) return void this.opensWindow('normal', { by: tab, who });
        // It shows the window with the new tab, wherever the person is, and also if the new one is behind.
        const isElsewhere = who === 'person' && its !== window;
        const wants = isElsewhere ? this.#wantsForLink(its, tab) : (): void => this.#wants(its, who);
        const [isBehind, isLink] = [reaction === 'behind', reaction === 'link'];
        const opened = this.#opensTab(its, { by: tab, isBehind, isApart: isBehind || isLink });
        if (!isBehind) this.#saysWhose(opened, tab);
        this.#showsNew(opened, wants, isLink);
        if (isBehind) this.#saysWhose(opened, tab);
        if (reaction === 'tab') tab.opened = opened;
        if (!isLink || this.#leaving) return;
        // The browser itself goes to that page, and gives it the keyboard inside of the window as at a press.
        if (its.isActive) return this.#tellsKeys();
        its.inside = 'page';
        return wants();
      }
      case 'fills':
        // It is refused if what is typed goes somewhere else, as far as the browser knows.
        if (!tab.isFull && (window.front !== tab || !this.#hasPage(window))) return;
        tab.isFull = !tab.isFull;
        // Nobody but the page hears of that, and it shows the window for it.
        if (tab.isFull) this.#comes(window, who);
        return;
      case 'window':
        tab.opened = this.opensWindow('popup', { by: tab, who }).front;
        return;
      case 'message':
        return this.#doesSlowly(() => this.shows(tab, who));
      case 'leaves':
        return this.#asksToLeave(tab, who);
      case 'question':
        if (window.front !== tab || tab.asker) return;
        tab.asker = who;
        return this.#asks(tab, who);
      case 'menu':
        return this.#pops(tab, who);
      case 'title':
        return this.#calls(tab, `Page ${next++}`);
    }
  }
  /** None comes over a question about the page. */
  #pops(tab: Tab, who: Who): void {
    const { window } = tab;
    if (window.isHidden || window.front !== tab || tab.asker) return;
    if (this.#menu) return this.#menu.of === window ? this.#endsMenu() : undefined;
    const win = next++ as Win;
    this.#menu = { win, of: window };
    if (who === 'person') this.#theirMenu = win;
    this.#sends.push(() => this.#server.pops(win, { [PROCESS]: [BROWSER], [KIND]: [`${KIND}_MENU`] }));
  }
  #endsMenu(): void {
    const { win } = this.#menu!;
    this.#menu = undefined;
    this.#sends.push(() => this.#server.drops(win));
  }
  /** Another app gives it an address. It opens that where it was last on this desktop, or else on any. */
  opensLink(): void {
    const all = this.#last.filter(({ kind, isSecret }) => kind === 'normal' && !isSecret);
    const desk = (win: Win, name: string): unknown => this.#server.read(win, name)?.[0];
    const shown = [desk(ROOT, SHOWN_DESK), EVERY_DESK];
    const window = all.find(({ win }) => shown.includes(desk(win, DESK))) ?? all[0];
    if (!window) return void this.opensWindow('normal', { who: 'person' });
    this.#showsNew(this.#opensTab(window, { isLink: true }), this.#wantsForLink(window));
  }
  /** With what this returns it wants the window in front. */
  #wantsForLink(window: Window, by?: Tab): () => void {
    const mirrors = this.#mirror.opensLink(by);
    return () => {
      const canGet = this.#canGet(window) || (window.isHidden && this.#isLeaving(window));
      this.#sends.push(() =>
        mirrors(() => {
          if (canGet && this.windows.includes(window)) this.#server.asks(window.win, 'app');
        }, window.win),
      );
      if (canGet) this.#comesBack(window);
    };
  }
  /** `isByBrowser`: it goes to the page by itself, and at once. */
  #showsNew(tab: Tab, wants: () => void, isByBrowser = false): void {
    this.#uses(tab.window);
    wants();
    if (isByBrowser) this.#saysPage(tab);
    else this.#goesToPage(tab);
  }
  /** The person can want a window with a notification or a list of the browser. */
  brings(window: Window, who: Who): void {
    this.#comes(window, who);
  }
  /** An extension wants somebody to look there, or not any more. */
  flashes(window: Window, isOn = true): void {
    this.#urges(window, isOn, (writes) => this.#mirror.both(writes, ['urges', window.win, isOn]));
  }
  /** Without agents it would go on asking for attention until the person comes there. */
  #isFound(window: Window): void {
    this.#urges(window, false, (writes) => this.#mirror.finds(writes, window.win));
  }
  /** It writes back all of the hints as it read them a moment ago. */
  #urges(window: Window, isOn: boolean, mirrors = (writes: () => void): void => writes()): void {
    if (window.isUrgent === isOn) return;
    window.isUrgent = isOn;
    this.#sends.push(() => {
      const [flags = 0, ...rest] = this.#server.numbers(window.win, HINTS);
      const hints = [isOn ? flags | URGENT : flags & ~URGENT, ...rest];
      const writes = (): void => this.#server.write(window.win, HINTS, hints);
      this.#sends.unshift(() => mirrors(writes));
    });
  }

  // ---- windows and tabs

  /** The X server has all that was sent before this. The extension is another process, and everything goes through this one. */
  #tellsLater(tell: () => void): void {
    this.#sends.push(() => void this.#tells.push(tell));
  }
  #says(name: string, ...what: readonly unknown[]): void {
    this.#tellsLater(() => happens(name, ...what));
  }
  #saysOf({ isSecret }: Window, name: string, ...what: readonly unknown[]): void {
    if (!isSecret) this.#says(name, ...what);
  }
  get #seenWindows(): readonly Window[] {
    return this.windows.filter(({ isSecret }) => !isSecret);
  }
  #seen(tab: Tab): object {
    const { id, window, title, url, opener } = tab;
    const its = { id, windowId: window.id, active: window.front === tab, title, url, index: window.tabs.indexOf(tab) };
    return { ...its, status: 'complete', discarded: false, ...(opener && { openerTabId: opener.id }) };
  }
  #seenWindow(window: Window): object {
    const { id, kind, isActive, front } = window;
    const focused = isActive && !front.isAsking && !this.#isLeaving(window);
    return { id, type: kind, focused, state: 'normal', alwaysOnTop: false, width: 900, height: 700 };
  }
  #tab(id: unknown): Tab {
    const found = this.#seenWindows.flatMap(({ tabs }) => tabs).find((tab) => tab.id === id);
    if (!found) throw Error(`No tab with id: ${String(id)}.`);
    return found;
  }
  #window(id: unknown): Window {
    const found = this.#seenWindows.find((window) => window.id === id);
    if (!found) throw Error(`No window with id: ${String(id)}.`);
    return found;
  }
  #calls(tab: Tab, title: string): void {
    tab.title = title;
    this.#saysOf(tab.window, 'tabs.onUpdated', tab.id, { title }, this.#seen(tab));
    this.#names(tab.window);
  }
  /** What stands on the window comes a while after the page has it. */
  #names(window: Window): void {
    this.does(() =>
      this.does(() => {
        const text = `${window.front.title} - Google Chrome`;
        this.#sends.push(() => this.#server.write(window.win, NAME, text));
      }),
    );
  }

  /** A popup has one tab and no more. All others go to the normal window that was used last. */
  #forTabs(window: Window): Window | undefined {
    if (window.kind === 'normal') return window;
    return this.#last.find(({ kind, isSecret }) => kind === 'normal' && isSecret === window.isSecret);
  }
  /** `isBehind`: the one in front stays there. */
  #opensTab(
    window: Window,
    { by, isLink = false, url = 'http://page/', isBehind = false, isApart = false }: Partial<Opening> = {},
  ): Tab {
    const isFirst = window.tabs.length === 0;
    // Of a page of this window it goes right after the one in front.
    const isNext = by?.window === window;
    // That one is then the only one from which others came, unless this one stays behind it.
    const isFrom = isNext || isLink;
    if (isFrom && !isBehind) for (const one of window.tabs) one.opener = undefined;
    const opener = isFrom ? window.front : by;
    const state = {
      opened: undefined,
      isFull: false,
      isAsking: false,
      asker: undefined,
      waits: undefined,
      waiter: 'person' as const,
    };
    const tab: Tab = {
      id: next++,
      window,
      title: `Page ${next++}`,
      url,
      opener,
      maker: by,
      isApart,
      ...state,
    };
    if (!isBehind && !isFirst) this.#changesPage(window, undefined, isApart);
    window.tabs = window.tabs.toSpliced(isNext ? this.#placeBeside(window, isBehind) : window.tabs.length, 0, tab);
    if (!isBehind || isFirst) window.front = tab;
    const says = (name: string, what: object): void => this.#saysOf(window, name, what);
    says('tabs.onCreated', this.#seen(tab));
    if (window.front === tab) says('tabs.onActivated', { tabId: tab.id, windowId: window.id });
    this.#names(window);
    return tab;
  }
  #saysWhose({ id, window, url }: Tab, by: Tab): void {
    this.#saysOf(window, 'webNavigation.onCreatedNavigationTarget', { sourceTabId: by.id, tabId: id, url });
  }
  /** Right after the tab in front, and one behind it after all others that came from there. */
  #placeBeside({ tabs, front }: Window, isBehind: boolean): number {
    let at = tabs.indexOf(front) + 1;
    const from = [front];
    const isFrom = ({ opener }: Tab): boolean => opener !== undefined && from.includes(opener);
    while (isBehind && at < tabs.length && isFrom(tabs[at]!)) from.push(tabs[at++]!);
    return at;
  }
  /**
   * The keyboard goes from one page to the other (`to`, or a new one). The browser says then that nobody has it, and nothing
   * after that. `isLate`: it says so later.
   */
  #changesPage(window: Window, to?: Tab, isLate = false): void {
    if (this.#menu?.of === window) this.#endsMenu();
    window.front.isAsking = false;
    const isPage = window.isActive && !this.#leaving;
    if (isPage && !isLate) this.#tellsKeys();
    if (window.inside === 'first') return;
    if (isPage) window.inside = 'page';
    else if (window.tabs.some((one) => one !== to && one.waits === 'message')) window.inside = 'window';
    else window.inside = this.#leaving && window.believes ? 'refused' : 'late';
  }
  #goesToPage(tab: Tab): void {
    this.does(() => this.#starts.push(() => this.#saysPage(tab)));
  }
  #saysPage({ id, window, url }: Tab): void {
    this.#saysOf(window, 'webNavigation.onBeforeNavigate', { tabId: id, frameId: 0, url });
  }
  opensWindow(kind: Window['kind'], { who, by, url, isBehind = false, isSecret, tab }: Opening): Window {
    const [server, win] = [this.#server, next++ as Win];
    const state = {
      hasKeys: false,
      believes: false,
      isActive: false,
      isPainted: false,
      isInUse: false,
      isHidden: false,
      isUrgent: false,
      inside: by ? ('page' as const) : ('first' as const),
    };
    const its = { id: next++, win, kind, isSecret: isSecret ?? by?.window.isSecret ?? false, tabs: [], ...state };
    // Its first tab comes right after it.
    const window = its as unknown as Window;
    this.windows = [...this.windows, window];
    this.#last = [...this.#last, window];
    const writes = (name: string, value: Value): void => void this.#sends.push(() => server.write(win, name, value));
    this.#sends.push(() => server.makes(win));
    writes(PROCESS, [BROWSER]);
    writes('WM_WINDOW_ROLE', kind === 'popup' ? 'pop-up' : 'browser');
    this.#saysOf(window, 'windows.onCreated', this.#seenWindow(window));
    if (tab) this.#moves(tab, window);
    else this.#opensTab(window, { by, url });
    if (by && !tab) this.#saysWhose(window.front, by);
    if (isBehind) this.#canGet(window);
    else this.#uses(window);
    if (!tab) this.#goesToPage(window.front);
    writes(NAME, `${window.front.title} - Google Chrome`);
    if (isBehind) writes(USER_TIME, [0]);
    // It says once more how the window is to be when it shows it.
    writes(STATE, []);
    const maps = (): void => server.maps(win, BROWSER_APP);
    const shows = (): void => {
      if (who === 'agent') maps();
      else this.#mirror.both(maps, ['opens', win, BROWSER_APP, isBehind, true, false]);
    };
    this.#shows.add(shows);
    if (isBehind) this.#pins(who, true);
    this.#sends.push(shows);
    if (isBehind) this.#pins(who, false);
    if (tab) this.#asksAgain(tab);
    // One that a page opens is wanted once at once, and twice more while it gets ready.
    const times = isBehind ? 0 : by ? 3 : 1;
    for (let i = 0; i < times; i++) this.does(() => this.#wants(window, who));
    return window;
  }
  /** The one in front of all, as far as it knows. While another one opens behind it, it lifts that one over all others. */
  get lifted(): Window | undefined {
    const [last] = this.#last;
    return last?.isInUse && !this.#server.states(last.win).includes('ABOVE') ? last : undefined;
  }
  #pins(who: Who, isOn: boolean): void {
    const [front] = this.#last;
    const pins = (): void => {
      if (!front || !this.windows.includes(front)) return;
      if (isOn) this.#pinned = front.isInUse ? front : undefined;
      if (isOn) this.#wasOver = this.#server.states(front.win).includes('ABOVE');
      if (this.#pinned) this.#server.lifts(this.#pinned.win, isOn || this.#wasOver);
    };
    this.#sends.push(() => (who === 'agent' ? pins() : this.#mirror.pins(pins, isOn)));
  }
  showsTab(tab: Tab): void {
    if (tab.window.front === tab) return;
    this.#changesPage(tab.window, tab);
    tab.window.front = tab;
    this.#saysOf(tab.window, 'tabs.onActivated', { tabId: tab.id, windowId: tab.window.id });
    this.#asksAgain(tab);
    this.#hasMessage(tab.window);
    this.#names(tab.window);
  }
  closesTab(tab: Tab): void {
    const { window } = tab;
    if (tab.waits === 'leaves') return this.#holds(tab, () => this.closesTab(tab));
    if (window.tabs.length === 1) return this.closes(window, false);
    if (window.front === tab) this.#changesPage(window);
    if (!this.#isLeaving(window)) this.#canGet(window);
    this.#isGone(tab, false);
    this.#leaves(tab);
    this.#lets(tab);
  }
  #isGone({ id, window }: Tab, isWindowClosing: boolean): void {
    this.#saysOf(window, 'tabs.onRemoved', id, { windowId: window.id, isWindowClosing });
  }
  #lets({ id }: Tab): void {
    if (this.#attached.delete(id)) this.#says('debugger.onDetach', { tabId: id }, 'target_closed');
  }
  /** `isWhole`: not only because its last tab was closed. */
  closes(window: Window, isWhole = true): void {
    if (!this.windows.includes(window)) return;
    if (isWhole && window.front.isAsking) {
      this.#endsQuestion(window);
      window.isActive = false;
    } else if (window.isActive && (isWhole || window.front.isAsking || this.#isLeaving(window))) this.#tellsKeys();
    this.#canGet(window);
    this.windows = this.windows.filter((one) => one !== window);
    this.#last = this.#last.filter((one) => one !== window);
    const tabs = window.tabs.toReversed();
    for (const tab of tabs) this.#isGone(tab, isWhole);
    for (const tab of tabs) this.#lets(tab);
    this.#changesPage(window);
    this.#sends.push(() => this.#mirror.both(() => this.#server.drops(window.win), ['closes', window.win]));
    this.does(() => this.#saysOf(window, 'windows.onRemoved', window.id));
  }
  /** Out of its window, which has others. */
  #leaves(tab: Tab): void {
    const { window } = tab;
    const next = this.#nextOf(tab);
    window.tabs = window.tabs.filter((one) => one !== tab);
    this.#handsOn(tab);
    if (window.front === tab) this.showsTab(next);
  }
  /** The tabs that came from it come from where it came itself now. */
  #handsOn(tab: Tab): void {
    for (const one of tab.window.tabs) if (one.opener === tab) one.opener = tab.opener;
  }
  /** One that came from it, or from where it came, or that one itself. The nearest, and first to the right. */
  #nextOf(tab: Tab): Tab {
    const { window, opener } = tab;
    const at = window.tabs.indexOf(tab);
    const others = [...window.tabs.slice(at + 1), ...window.tabs.slice(0, at).toReversed()];
    return (
      others.find((one) => one.opener === tab) ??
      others.find((one) => opener && one.opener === opener) ??
      others.find((one) => one === opener) ??
      others[0]!
    );
  }
  #moves(tab: Tab, to: Window): void {
    const from = tab.window;
    if (from === to) {
      this.#handsOn(tab);
      return void (to.tabs = [...to.tabs.filter((one) => one !== tab), tab]);
    }
    if (from.tabs.length > 1) this.#leaves(tab);
    else this.closes(Object.assign(from, { tabs: [] }), false);
    tab.window = to;
    tab.isAsking = false;
    to.tabs = [...to.tabs, tab];
    this.#says('tabs.onAttached', tab.id, { newWindowId: to.id, newPosition: to.tabs.length - 1 });
    if (to.tabs.length === 1) {
      to.front = tab;
      this.#says('tabs.onActivated', { tabId: tab.id, windowId: to.id });
    }
    this.#names(to);
  }

  // ---- what the extension can ask of it

  /** Each is done in its turn, and the answer comes after all that was told before. */
  calls(name: string, given: readonly unknown[]): unknown {
    if (name === 'debugger.sendCommand') return this.#commands(given as never);
    const work = this.#functions[name];
    if (!work) return undefined;
    return new Promise((done, fail) => {
      this.does(() => {
        try {
          const found = work(...(given as readonly never[]));
          this.#tellsLater(() => done(found));
        } catch (error) {
          this.#tellsLater(() => fail(error));
        }
      });
    });
  }
  #commands([{ tabId }, method, params]: [{ tabId: number }, string, Params?]): Promise<object> {
    const isAnswer = method === 'Page.handleJavaScriptDialog';
    const isPress = params?.type === 'mousePressed';
    const isKey = params?.key === 'Tab' && params.type !== 'keyUp';
    if (!isAnswer && !isPress && !isKey && !params?.userGesture) return Promise.resolve(ANSWERS[method] ?? {});
    return new Promise((done, fail) => {
      this.does(() => {
        const tab = this.#seenWindows.flatMap(({ tabs }) => tabs).find(({ id }) => id === tabId);
        if (!tab) return this.#tellsLater(() => fail(Error('Debugger is not attached to the tab.')));
        const reaction = this.reactions.get(tab) ?? 'nothing';
        if (isAnswer) this.answers(tab, 'agent');
        else if (isPress) this.presses(tab, reaction, 'agent');
        else if (isKey) this.goesOut(tab, 'agent');
        else this.does(() => this.#reacts(tab, reaction, 'agent'));
        // The page had it by then.
        this.does(() => this.#tellsLater(() => done({})));
      });
    });
  }
  readonly #functions: { readonly [name: string]: ((...given: readonly never[]) => unknown) | undefined } = {
    'tabs.get': (id) => this.#seen(this.#tab(id)),
    'tabs.query': ({ url, windowId, active }: { url?: string; windowId?: number; active?: boolean }) =>
      this.#seenWindows
        .flatMap(({ tabs }) => tabs)
        .filter((tab) => url === undefined || tab.url === url)
        .filter((tab) => windowId === undefined || tab.window.id === windowId)
        .filter((tab) => active === undefined || (tab.window.front === tab) === active)
        .map((tab) => this.#seen(tab)),
    'tabs.create': ({ url, windowId, active }: { url: string; windowId: number; active: boolean }) => {
      const its = this.#forTabs(this.#window(windowId));
      const window = its ?? this.opensWindow('normal', { who: 'person', url });
      const tab = its ? this.#opensTab(window, { url, isBehind: !active }) : window.front;
      if (active && !window.isActive) {
        // The page gets the keyboard inside of the window at once, and as at a press the window is wanted for that.
        if (!this.#leaving) window.inside = 'page';
        if (window.believes) this.#comesBack(window);
        else this.#wants(window, 'person');
      }
      if (its) this.#goesToPage(tab);
      return this.#seen(tab);
    },
    'tabs.update': (id, { active }: { active?: boolean }) => {
      const tab = this.#tab(id);
      if (active) this.showsTab(tab);
      return this.#seen(tab);
    },
    'tabs.move': (id, { windowId }: { windowId: number }) => {
      const tab = this.#tab(id);
      this.#moves(tab, this.#window(windowId));
      return this.#seen(tab);
    },
    'tabs.remove': (id) => this.closesTab(this.#tab(id)),
    'windows.get': (id) => this.#seenWindow(this.#window(id)),
    'windows.getAll': ({ windowTypes, populate }: { windowTypes?: readonly string[]; populate?: boolean } = {}) =>
      this.#seenWindows
        .filter(({ kind }) => !windowTypes || windowTypes.includes(kind))
        .map((one) => ({
          ...this.#seenWindow(one),
          ...(populate && { tabs: one.tabs.map((tab) => this.#seen(tab)) }),
        })),
    'windows.getLastFocused': ({ windowTypes }: { windowTypes?: readonly string[] } = {}) => {
      const window = this.#last.find(({ kind, isSecret }) => !isSecret && (!windowTypes || windowTypes.includes(kind)));
      if (!window) throw Error('No last-focused window');
      return this.#seenWindow(window);
    },
    // Only its own window has an address from the start. The other one is for a link that the person followed.
    'windows.create': ({ url, tabId, focused }: { url?: string; tabId?: number; focused?: boolean }) => {
      const tab = tabId === undefined ? undefined : this.#tab(tabId);
      const who = tab ? 'person' : 'agent';
      return this.#seenWindow(this.opensWindow('normal', { who, url, tab, isBehind: focused === false }));
    },
    'windows.update': (id, { focused, drawAttention }: { focused?: boolean; drawAttention?: boolean }) => {
      const window = this.#window(id);
      if (focused) this.#comes(window, 'agent');
      if (drawAttention) this.flashes(window);
      // Ours says so after a question of an agent's page. Then it is over for any other reason too (SPEC-EXTENDED.md, 18).
      if (drawAttention === false) this.#isFound(window);
      return this.#seenWindow(window);
    },
    'windows.remove': (id) => this.closes(this.#window(id)),
    'debugger.attach': ({ tabId }: { tabId: number }) => {
      this.#attached.add(this.#tab(tabId).id);
      if (this.#hasBar) return;
      this.#hasBar = true;
      // In each window it says so over the page. That moves all that is on the page.
      this.#doesSlowly(() => {
        if (this.#menu) this.#endsMenu();
        for (const window of this.windows) if (!window.isHidden) this.#canGet(window);
      });
    },
    'debugger.detach': ({ tabId }: { tabId: number }) => {
      if (!this.#attached.delete(tabId)) throw Error(`Debugger is not attached to the tab with id: ${tabId}.`);
    },
    'storage.local.get': () => ({ ...this.#stored }),
    'storage.local.set': (values: object) => void Object.assign(this.#stored, values),
    'storage.local.remove': (name: string) => {
      delete this.#stored[name];
    },
    'runtime.getPlatformInfo': () => ({ os: 'linux' }),
    'webNavigation.getAllFrames': () => [{ frameId: 0 }],
    'scripting.executeScript': ({ target }: { target: { tabId: number } }) => {
      const tab = this.#tab(target.tabId);
      const found = [{ frameId: 0 }];
      if (!tab.waits) return found;
      return new Promise((done) => this.#holds(tab, () => this.#tellsLater(() => done(found))));
    },
  };
}
