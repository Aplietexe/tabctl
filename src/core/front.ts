// Which window has the keyboard on X11, and whose doing that was.
//
// An agent disturbs nobody as long as Chrome wants no window in front. So this sees to that:
//
// - The agents' windows are away. They take no keyboard and stay under all others, from before the window manager gets them
//   until the person goes there.
// - Agents use tabs in the person's windows too. Chrome wants a window in front when something is pressed there and it does
//   not have the keyboard. So where an agent uses the tab in front, Chrome is led to believe that it has.
//
// What is left is rare. A page opens a tab or fills the screen, or something is pressed while Chrome shows a question over
// the page, and Chrome wants its window in front once. The person can want the same window through Chrome, with a
// notification or a link in another app, and both look the same. So it is undone at once, and the extension says whether an
// agent was the reason. If not, the person gets the window after all.
//
// Where no agent has to do with it, nothing is done: no order comes out of here.
import { namesOf, type Titled } from './front-names.ts';
import type { Manner } from './front-manner.ts';
import { Order } from './front-order.ts';
import { Recent } from './front-recent.ts';
import { Use } from './front-use.ts';
import { NONE, type Win, type WindowId } from './names.ts';

/** Of these two a window is. What a page of an agent opened is the agents'. */
export type Whose = 'agents' | 'person';

/** What the window manager says of a window. */
export interface Look {
  readonly win: Win;
  /** Its process. */
  readonly app: number | undefined;
  /** Chrome has tabs there. */
  readonly isChrome: boolean;
  /** Nothing if it is on all of them. */
  readonly desk: number | undefined;
  readonly isHidden: boolean;
  /** It fills the screen. */
  readonly isFull: boolean;
  /** Always over all others, or under them. */
  readonly layer: 'over' | 'under' | undefined;
  /** It asks for attention, such as with a colour in the list of windows. */
  readonly calls: boolean;
  /** It did not want the keyboard when it came. */
  readonly isQuiet: boolean;
}
/** As it was at that moment, and of what happened later nothing. */
export interface Windows {
  /** The desktop that is shown, and how often that changed. */
  readonly desk: number | undefined;
  readonly turns: number;
  /** All windows, the lowest first. */
  readonly all: readonly Look[];
  /** Which of them another helper took for the agents'. */
  readonly agents: readonly Win[];
}
/** What nobody can see, as another helper or an app had left it. */
export interface Before {
  /** The windows of Chrome in which the person was, as it told of them last. */
  readonly persons: readonly Win[];
  /** Those of the agents' that were not away. */
  readonly known: readonly Win[];
  /** Those of them that had the keyboard when their desktop was left. That is not shown yet. */
  readonly left: readonly Win[];
}
export interface Seen extends Titled {
  /** Agents use the tab in front there, or only others. */
  readonly use: 'front' | 'behind' | null;
  /** Their own window. */
  readonly isOurs: boolean;
  /** When Chrome last said that this is the last one that was used. The highest number is the latest, and 0 is never. */
  readonly lastAt: number;
  /** Since then it has said so of no other one, also not of one that the extension does not see. */
  readonly isLast: boolean;
  /** When an agent was about to press there last and Chrome knew that the page does not have the keyboard. As `lastAt`. */
  readonly doubtedAt: number;
  /** A page of an agent asks there whether it may be left. Until somebody answers, no page of Chrome gets the keyboard. */
  readonly isAsking: boolean;
}

/** Because of whom Chrome does something with a window, as far as the extension knows. */
export interface Reason {
  readonly window: WindowId;
  readonly of: Whose;
  readonly at: number;
  /** In the page that did that. The person can have pressed there too. */
  readonly last: LastInput | undefined;
}
/** A page can open a window or bring one up only if somebody pressed something just before, there or in one that it knows. */
export interface LastInput {
  /** An agent last did then in one of these pages, if that was so lately that something can come of it. */
  readonly since: number | undefined;
  /** One of them was in front in each of these windows until then, or still is. */
  readonly seenIn: readonly { readonly window: WindowId; readonly until: number | undefined }[];
}

/** All times are in ms by the clock of the X server. */
export type FrontEvent =
  | ({ readonly on: 'windows' } & Windows)
  /** The keys go to this window now. */
  | { readonly on: 'front'; readonly win: Win }
  /** Nobody can see that one now. It is closed or hidden, or another desktop is shown. */
  | { readonly on: 'gone'; readonly win: Win }
  /** Chrome made a window. The window manager may not know of it yet. */
  | { readonly on: 'made'; readonly win: Win; readonly isPopup: boolean }
  /** And now it has it. If nobody held it back, it would come in front. */
  | { readonly on: 'came'; readonly win: Win }
  /** Whose a new window is. The extension says it of one after the other, but not of all. `isOurs`: it opened behind all others. */
  | ({ readonly on: 'newWindow'; readonly isPopup: boolean; readonly isOurs: boolean } & Reason)
  /**
   * All windows that the extension sees. `isOpening`: the window of the agents is about to open. `id`: somebody waits until
   * Chrome wants none of them in front any more in which agents use tabs, or until that window can open.
   */
  | {
      readonly on: 'uses';
      readonly windows: readonly Seen[];
      readonly isOpening: boolean;
      readonly id: number | undefined;
    }
  /** Chrome does not believe any more that this one has the keyboard. */
  | { readonly on: 'doubted'; readonly win: Win }
  /** Chrome shows something over all windows, such as a menu. Only one that has the keyboard, as far as it knows, does that. */
  | { readonly on: 'shown' }
  /** An app wants this window of its own in front, and so does Chrome. No `at` where nobody hears what the person does. */
  | { readonly on: 'asked'; readonly win: Win; readonly at: number | undefined }
  /** An app wants this window of its own over all others. */
  | { readonly on: 'lifted'; readonly win: Win }
  /** Because of whom Chrome wants a window in front, once. The extension cannot say it of all. */
  | ({ readonly on: 'caused' } & Reason)
  /**
   * The person did something outside of all windows: they clicked on a message, a panel or a menu, or used a shortcut that
   * works everywhere. `isPick`: the shortcut is over. The window manager may bring what they picked in front right after that.
   */
  | { readonly on: 'acted'; readonly at: number; readonly isPick: boolean }
  /** The person clicked in it at that time, or took it from a list of windows. NONE: on what is behind all of them. */
  | { readonly on: 'chose'; readonly win: Win; readonly at: number | undefined }
  /** `last`: of the window that the question was about. */
  | { readonly on: 'passed'; readonly round: number; readonly last?: LastInput | undefined };

type Peer = 'chrome' | 'extension' | 'manager';
export type FrontOrder =
  /** Chrome believes that it has the keyboard, or what is true. `learn`: it hears anew that this one has it. */
  | { readonly do: 'believe' | 'doubt' | 'learn'; readonly win: Win }
  /**
   * It takes no keyboard and stays under all others, whatever anybody wants, or not any more. `sink`: it goes down there and
   * asks for no attention.
   */
  | { readonly do: 'hold' | 'sink' | 'rise'; readonly win: Win }
  /**
   * `use`: the keys go there, and the window manager takes it for the one used last on its desktop. It may stay where it is.
   * NONE: nobody has them, as before.
   */
  | { readonly do: 'activate' | 'use' | 'hide'; readonly win: Win }
  /** The window manager takes it for one used before that one, and for that puts it under it. */
  | { readonly do: 'before'; readonly win: Win; readonly next: Win }
  /**
   * The window manager looks anew at whether it takes the keyboard. Some put it where a new one comes then. `under`: this one
   * is over all others meanwhile.
   */
  | { readonly do: 'renew'; readonly win: Win; readonly under: Win | undefined }
  /** Right under that one, or under all. */
  | { readonly do: 'lower'; readonly win: Win; readonly under: Win | undefined }
  /** Right over that one. */
  | { readonly do: 'raise'; readonly win: Win; readonly over: Win }
  | { readonly do: 'send'; readonly win: Win; readonly desk: number | undefined }
  /** It asks for attention, or not any more. */
  | { readonly do: 'call' | 'calm'; readonly win: Win }
  /** Show this desktop. */
  | { readonly do: 'go'; readonly desk: number }
  /** For the next helper: it is the agents'. The rest is as in `Before`. */
  | { readonly do: 'mark'; readonly win: Win; readonly isKnown: boolean; readonly isLeft: boolean }
  /**
   * Answered with `passed` when `by` has done all that it was sent before, and told what it knows. `window`: Chrome wants
   * this one in front, and somebody knows why.
   */
  | { readonly do: 'pass'; readonly round: number; readonly by: Peer; readonly window?: WindowId | undefined }
  /** The agent that waits with this `id` can go on. */
  | { readonly do: 'ready'; readonly id: number }
  /**
   * The windows of Chrome in which the person was, the latest first, and then those of theirs in which they never were. The
   * extension cannot see that itself where Chrome believes that they are there already. `windows`: those that it can see, and
   * null where nobody can tell which one it is. `here`: all of theirs on the desktop that is shown. `led`: because of agents
   * Chrome can take these for used later than they were.
   */
  | {
      readonly do: 'tell';
      readonly persons: readonly Win[];
      readonly windows: readonly (WindowId | null)[];
      readonly here: readonly WindowId[];
      readonly led: readonly WindowId[];
    }
  /** The helper has something to do also when no agent has asked for anything for long, or not. */
  | { readonly do: 'stay'; readonly isNeeded: boolean };

/** The window manager hears of these too, and may have to do something then. */
const SEEN: ReadonlySet<FrontEvent['on']> = new Set(['windows', 'front', 'gone', 'came', 'asked', 'lifted', 'chose']);
/** After any other order the screen looks different. */
const UNSEEN: ReadonlySet<FrontOrder['do']> = new Set([
  'believe',
  'doubt',
  'learn',
  'mark',
  'pass',
  'ready',
  'stay',
  'tell',
]);

/** The person clicked in this window. */
interface Click {
  readonly win: Win;
  /** If the extension sees it. */
  readonly window: WindowId | undefined;
  readonly at: number;
}
/** Chrome wanted one of its windows in front. */
interface Ask {
  readonly win: Win;
  readonly at: number | undefined;
  /** When the person had done something outside of all windows by then, and whether they were in one of Chrome's. */
  readonly acted: number;
  readonly isInChrome: boolean;
  /** Where the person was then, or if that one is gone, where the window manager put them. */
  from: Win;
  /** No agent works there, so it is let be until somebody says that an agent was the reason. */
  readonly isLikely: boolean;
  /** As it was then. If it asked for attention already, a window manager that does not bring it does nothing. */
  readonly was: Look;
  /**
   * The window manager was at something else when this came, about to show another desktop or to give the keyboard to the next
   * window there. That is not because of this.
   */
  after: 'desk' | 'front' | undefined;
  /** Because of whom, if the extension said so. */
  told: Whose | undefined;
  last: LastInput | undefined;
  /** Chrome knew that the page in front there does not have the keyboard. Whatever that page does can be the reason then. */
  readonly isKnowing: boolean;
  /** The window manager gave it the keyboard, or had done so already. */
  isGranted: boolean;
  /** Chrome is still at what made it want that. If it wants the same once more meanwhile, that has the same reason. */
  isGoing: boolean;
  /** So often it wanted it, and the window manager comes to each time. */
  times: number;
  isOver: boolean;
}

/** Because of us, `desk` is shown, and one of these can come in front. */
interface Bringing {
  readonly wins: readonly Win[];
  readonly desk?: number;
}

interface Belief {
  /** Chrome has it. */
  isSure: boolean;
  /** It had it before, and something took it away. So agents can be at work there. If not, they wait until it has it. */
  readonly isAgain: boolean;
  /** As the extension had it by then. If that is later now, it was lost. */
  readonly doubtedAt: number;
}

/** So often in a row the window manager is told the same thing. Then it has its reasons. */
const TRIES = 3;
/** So long after a click on a message its page can bring the window up, and so long after a click in a page that one can. */
const [ACTS_MS, PRESS_MS] = [10_000, 5_500];

export class Front {
  #orders: FrontOrder[] = [];
  readonly #waits = new Map<number, (last: LastInput | undefined) => void>();
  #round = 0;
  /** So often something can be on the screen already that we have not heard of. */
  #unsettled = 0;

  #screen: Windows;
  #front: Win;
  /** The one that had them until just now. Now nobody has, and that is not because of us. */
  #lost: Win = NONE;
  /** Nobody can see that one any more, and the window manager picks the next one. NONE: one of another desktop. */
  #gone: Win | undefined;
  /** Those of the agents' that had the keyboard when their desktop was left, until that is shown again. */
  readonly #left = new Set<Win>();
  /** The same for the desktop that was shown just now. */
  #wanted: readonly Win[] = [];
  /** Where the person is and was. A new window is one of these before it is known whose it is. */
  readonly #use: Use;
  /** The keys go somewhere else than where the person is. */
  #isAstray = false;
  /** The window manager has not done yet all that we asked for. */
  #bringing: readonly Bringing[] = [];
  #tries = 0;
  /** What the person clicked in, as long as something can come of that. */
  #clicks: readonly Click[] = [];
  /** When they did something outside of all windows, until another window comes in front: then that was for this one. */
  #acted = -Infinity;
  /** They chose that one, and the window manager may not have come to that yet. */
  #chosen: Win | undefined;
  /** They picked one with a shortcut such as Alt+Tab, and it comes in front before anything else does. */
  #isPicking = false;
  readonly #manner: Manner;
  readonly #order: Order;

  readonly #agents = new Set<Win>();
  /** Those of them in which the person has been, until they are away again. */
  readonly #known = new Set<Win>();
  /** What the next helper would know of each. */
  readonly #marks = new Map<Win, string>();
  /** New ones of Chrome, the oldest first, and whether each is a popup. Nobody knows yet whose they are. */
  readonly #fresh = new Map<Win, boolean>();
  /** Those of them that are held back until then. */
  readonly #held = new Set<Win>();
  /** New ones that the window manager does not have yet. */
  readonly #coming = new Set<Win>();
  /** They are the person's, and the window manager may not have them yet. */
  readonly #freed = new Set<Win>();
  /** The last one that Chrome made. */
  #newest: Win | undefined;
  /** Which one it would have lifted without agents when it showed each new one. */
  readonly #lifted = new Map<Win, Win | undefined>();
  /** The window manager looks at these anew, and may change their desktop and place for that. */
  readonly #renewed = new Set<Win>();
  /** It did not come in front when it would have without us. A window manager may still have to bring it up. */
  #owed: Win | undefined;
  /** Those that are away, and how often in a row that was said. */
  readonly #sunk = new Map<Win, number>();

  /** As the extension told of them last. */
  #windows: readonly Seen[] | undefined;
  /** Which window is which. */
  #ids: ReadonlyMap<Win, WindowId> = new Map();
  /** Closed, though the extension can still tell of them. */
  readonly #past = new Set<WindowId>();
  /** If not, another helper knew better which one was the person's. */
  readonly #isFirst: boolean;
  /** Chrome is led to believe that these have the keyboard. */
  readonly #beliefs = new Map<Win, Belief>();
  /** And of these it knows better since. */
  readonly #doubted = new Set<Win>();
  /** So much of what it is told of that has not reached it yet. */
  #unheard = 0;
  /** Agents that wait until it does. */
  #waiting: readonly number[] = [];
  /** The window of the agents is about to open. */
  #isOpening = false;
  #asks: readonly Ask[] = [];
  /** They fill the screen since the person left them. */
  readonly #filled = new Set<Win>();
  /** Told before it was heard that Chrome wanted these. */
  readonly #reasons = new Set<{ readonly window: WindowId; readonly of: Whose }>();
  /** The windows of Chrome in the order in which the person was there. */
  readonly #persons = new Recent();
  /** The same as the extension has it. */
  #told: string | undefined;
  /** And as Chrome has them. */
  readonly #chromes = new Recent((win) => this.#ids.has(win));
  /** What Chrome said of its last window up to this number is known there. */
  #heard = 0;
  /** So often something happened after which the one in front may not be the last one for Chrome. */
  #stirs = 0;
  /** Chrome has said all that it says of so many of these, and as far as that was needed, the one in front is the last one. */
  #compared = 0;
  #reminded = 0;
  #isComparing = false;
  /** Because of agents or of us Chrome can take these for used later than the person was there. */
  readonly #led = new Set<Win>();
  /** Chrome has to hear anew of all that it believes. */
  #isStale = false;
  /** A page of an agent asks whether it may be left. Until somebody answers, Chrome gives the keyboard to no page. */
  #isAsking = false;
  /** One did. So the page in front may not know that it has the keyboard. */
  #isDeaf = false;
  #isNeeded = false;

  constructor(front: Win, screen: Windows, manner: Manner, { persons, known, left }: Before) {
    [this.#front, this.#screen, this.#manner, this.#isFirst] = [front, screen, manner, persons.length === 0];
    for (const win of persons.toReversed()) this.#persons.isLast(win);
    // What was used last is also the highest, as a rule, and what is hidden was not used since.
    const isAway = (win: Win): boolean => screen.agents.includes(win) && !known.includes(win);
    const others = screen.all.filter(({ win }) => win !== front && !isAway(win));
    const { hidden = [], seen = [] } = Object.groupBy(others, ({ isHidden }) => (isHidden ? 'hidden' : 'seen'));
    this.#use = new Use([...[...hidden, ...seen].map(({ win }) => win), front], manner, {
      now: () => ({ desk: this.#screen.desk, front: this.#front }),
      desk: () => this.#order.desk,
      look: this.#look,
      isNew: this.#isNew,
      isAway: this.#isAway,
    });
    for (const win of screen.agents) this.#agents.add(win);
    for (const win of known) this.#known.add(win);
    for (const win of screen.agents) if (left.includes(win)) this.#left.add(win);
    this.#order = new Order(screen, manner);
    if (this.#isChrome(front)) this.#chromes.uses(front);
    // If Chrome wanted one in front and that came to nothing, it asks for attention since. Others do too, and what another
    // helper undid nobody can see.
    for (const { win, isChrome, calls } of screen.all)
      if (isChrome && (calls || !this.#isFirst)) this.#chromes.canBeInUse(win);
  }

  #look = (win: Win): Look | undefined => this.#screen.all.find((look) => look.win === win);
  /** The screen can change yet because of what happened last, or has and we did not hear of that. */
  get #isMoving(): boolean {
    return this.#unsettled > 0 || this.#orders.some((order) => !UNSEEN.has(order.do));
  }
  /** Nothing is on its way. */
  get rests(): boolean {
    return this.#waits.size + this.#unsettled + this.#fresh.size + this.#freed.size === 0 && !this.#isAstray;
  }

  step(event: FrontEvent): readonly FrontOrder[] {
    this.#orders = [];
    if (SEEN.has(event.on)) this.#settles();
    this.#take(event);
    this.#owes();
    this.#sinks();
    this.#leads();
    this.#compares();
    this.#fallsBack();
    this.#goesHome();
    this.#tidies();
    this.#tells();
    this.#reminds();
    // Until the window manager is through with them, nobody can tell from the screen whether it is as it should be.
    const last = this.#orders.findLastIndex((order) => order.do === 'pass' && order.by === 'manager');
    if (this.#orders.slice(last + 1).some((order) => !UNSEEN.has(order.do))) this.#settles();
    return this.#orders;
  }

  #take(event: FrontEvent): void {
    switch (event.on) {
      case 'windows':
        return this.#sees(event);
      case 'front':
        return this.#comes(event.win);
      case 'gone': {
        const { win } = event;
        if ([this.#front, this.#lost].includes(win)) this.#gone = win;
        // If it can be seen again by then and no other desktop was shown, somebody hid it, and Chrome wanted it right after that.
        const [desk, { turns }] = [this.#look(win)?.desk, this.#screen];
        return this.#settles(() => {
          const isBack = this.#isShown(win, this.#screen.desk) && this.#look(win)!.desk === desk;
          if (isBack && turns === this.#screen.turns && !this.#renewed.has(win)) this.#order.isHidden(win);
        });
      }
      case 'made': {
        const { win } = event;
        this.#newest = win;
        this.#coming.add(win);
        this.#fresh.set(win, event.isPopup);
        this.#chromes.opens(win);
        this.#holds(win);
        // Nobody says anything of some windows of the person's, such as one that keeps no history.
        return this.#after('chrome', () =>
          this.#after('extension', () => {
            if (this.#fresh.has(win)) this.#frees(win);
          }),
        );
      }
      case 'came': {
        const { win } = event;
        if (!this.#coming.delete(win)) return;
        // It can have read there that this one takes the keyboard before we had written that it takes none.
        if (this.#isAway(win)) this.#orders.push({ do: 'renew', win, under: undefined });
        if (!this.#isNew(win)) return;
        // Without agents it would have been the one where the person is, if they are in one.
        const lifted = this.#lifted.get(win) ?? this.#chromes.last;
        const isHere = this.#home === this.#persons.last;
        const isByAgents = lifted !== undefined && (this.#led.has(lifted) || this.#beliefs.has(lifted));
        if (isByAgents) this.#lifted.set(win, isHere ? this.#home : undefined);
        this.#use.comes(win);
        return this.#use.goes(win);
      }
      case 'newWindow': {
        // It can have opened before this was there.
        const [known] = [...this.#ids].find(([, window]) => window === event.window) ?? [];
        if (known !== undefined) {
          if (this.#whose(event) === 'agents') this.#agents.add(known);
          return;
        }
        const fresh = [...this.#fresh];
        const canBe = (one: Win): boolean => !event.isOurs || this.#look(one)?.isQuiet !== false;
        const its = fresh.find(([one, isPopup]) => isPopup === event.isPopup && canBe(one));
        const [win] = its ?? fresh[0] ?? [];
        if (win === undefined || this.#past.has(event.window)) return;
        this.#ids = new Map([...this.#ids, [win, event.window]]);
        const of = this.#whose(event);
        if (of === 'person') return this.#frees(win);
        // Chrome wants each new one in front.
        for (const ask of this.#asks) if (ask.win === win) ask.told = of;
        this.#fresh.delete(win);
        if (this.#held.delete(win)) this.#use.forgets(win);
        return void this.#agents.add(win);
      }
      case 'uses':
        // What it had said before that is only good for the order.
        if (!this.#windows) this.#heard = Math.max(0, ...event.windows.map(({ lastAt }) => lastAt));
        [this.#windows, this.#isOpening] = [event.windows, event.isOpening];
        if (event.id !== undefined) this.#waiting = [...this.#waiting, event.id];
        return;
      case 'doubted':
        return this.#knowsBetter(event.win);
      case 'shown':
        // It takes the next click of the person, wherever that is. It goes when Chrome hears that the keyboard is elsewhere,
        // and that comes before each belief.
        this.#isStale = true;
        return;
      case 'asked':
        return this.#asked(event.win, event.at);
      case 'acted':
        [this.#acted, this.#isPicking] = [event.at, event.isPick];
        return event.isPick ? this.#settles(() => (this.#isPicking = false)) : undefined;
      case 'lifted':
        if (!this.#isChrome(event.win)) return;
        // One that was over all others before is told to stay there when the new one has come.
        if (this.#newest !== undefined && !this.#lifted.has(this.#newest)) this.#lifted.set(this.#newest, event.win);
        // It is over them again by its own doing where that is right.
        this.#order.touches(event.win);
        // That is for one step of Chrome, and until it is through with that the window has no place.
        return this.#awaitsChrome();
      case 'caused': {
        const { window } = event;
        const of = this.#whose(event);
        const open = this.#asks.filter(({ win }) => this.#canBe(window, win));
        const untold = open.filter(({ told }) => !told);
        // One that nobody could explain comes before one that is the agents' as far as it is known here. And what the person
        // wants can come while Chrome is still at what an agent did.
        const ask = untold.find(this.#isPersons) ?? untold[0] ?? (of === 'person' ? open[0] : undefined);
        if (ask) return void (ask.told = of);
        const reason = { window, of };
        this.#reasons.add(reason);
        return this.#after('chrome', () => void this.#reasons.delete(reason));
      }
      case 'chose': {
        const { win, at } = event;
        this.#chosen = win;
        this.#settles(() => {
          if (this.#chosen === win) this.#chosen = undefined;
        });
        // Some window managers take the keyboard from all windows then.
        if (win === NONE) return;
        if (at !== undefined) {
          const those = this.#clicks.filter((click) => at - click.at <= ACTS_MS);
          this.#clicks = [...those, { win, window: this.#ids.get(win), at }];
        }
        // What we asked for can come in between.
        const isFine = !this.#isAstray && !this.#isReturning && !this.#isUnwanted(win);
        // They want it, whose ever it is.
        if (this.#held.delete(win)) this.#orders.push({ do: 'rise', win });
        return isFine ? this.#isDue(win, true) : this.#visits(win);
      }
      case 'passed': {
        const next = this.#waits.get(event.round);
        this.#waits.delete(event.round);
        return next?.(event.last);
      }
    }
  }

  #after(by: Peer, next: (last: LastInput | undefined) => void, window?: WindowId): void {
    this.#waits.set(++this.#round, next);
    this.#orders.push({ do: 'pass', round: this.#round, by, window });
  }
  /** It does something, and then the window manager may have to do something about that. */
  #awaitsChrome(): void {
    this.#unsettled++;
    this.#after('chrome', () => {
      this.#unsettled--;
      this.#settles();
    });
  }
  /** When the window manager answers, it has told what came of this. */
  #settles(then: () => void = () => {}): void {
    this.#unsettled++;
    this.#after('manager', () => {
      this.#unsettled--;
      then();
    });
  }

  // ---- where the person is

  get #home(): Win {
    return this.#use.home;
  }
  /** Nobody goes there without choosing it, so it got the keyboard because of an agent, or of us. */
  #isUnwanted(win: Win): boolean {
    const open = this.#asks.filter(({ isOver }) => !isOver);
    // On the way from one window to another nobody can have it for a moment.
    if (win === NONE) return open.length > 0 || this.#isReturning || this.#hasNew;
    const { desk } = this.#order;
    // And only then it can be the next one there.
    const isNext = ({ after, was }: Ask): boolean =>
      after !== undefined && !was.isHidden && (was.desk ?? desk) === desk;
    return open.some((ask) => ask.win === win && !isNext(ask)) || this.#isAway(win) || this.#isBrought(win);
  }
  get #isReturning(): boolean {
    return this.#bringing.length > 0;
  }
  /** One came since the person went anywhere. It can have had the keyboard before anybody listened there. */
  get #hasNew(): boolean {
    return this.#isNew(this.#use.last(() => true) ?? NONE);
  }
  #isBrought = (win: Win): boolean => this.#bringing.some(({ wins }) => wins.includes(win));
  #comes(win: Win): void {
    const isChosen = win === this.#chosen || (this.#isPicking && win !== NONE);
    if (win === NONE) this.#lost = this.#isReturning || isChosen ? NONE : this.#front;
    this.#hasKeys(win);
    if (this.#isChrome(win)) this.#chromes.uses(win);
    this.#stirs++;
    this.#use.gets(win);
    for (const ask of this.#asks) ask.isGranted ||= ask.win === win && !ask.isOver && !ask.after;
    if (win === this.#home) {
      // Chrome hears of that too. If a page asks whether it may be left, it lets that window ask for attention then.
      if (this.#isAstray && this.#isChrome(win)) this.#awaitsChrome();
      this.#isAstray = false;
    } else if (isChosen) this.#goes(win);
    else if (this.#isUnwanted(win)) {
      this.#isAstray = true;
      this.#order.touches(win);
      if (this.#isChrome(win)) this.#led.add(win);
    } else if (this.#gone !== undefined) this.#isPicked(win);
    else this.#goes(win);
    if (win === NONE) return;
    this.#gone = undefined;
    for (const ask of this.#asks) ask.after = undefined;
  }
  /** Of one that lost the keyboard Chrome believes that it has it, or it knows better. */
  #hasKeys(win: Win): void {
    const before = this.#front;
    this.#front = win;
    if (win !== before && !this.#beliefs.has(before)) this.#chromes.leaves(before);
  }
  /** The window manager took it for the next one. It also goes by what agents changed, so that can be another one. */
  #isPicked(win: Win): void {
    const next = win !== NONE && this.#order.isTouched(win) ? this.#next : win;
    for (const ask of this.#asks) if (ask.from === this.#home) ask.from = next;
    this.#goes(next, true);
    this.#isAstray = next !== win;
  }
  /** Whom it takes for the next one if no agent changed what it goes by. */
  get #next(): Win {
    const isFine = (win: Win): boolean => {
      const isIn = win !== this.#gone && this.#isSeen(win, this.#order.desk) && !this.#isUnwanted(win);
      return isIn && (!this.#manner.isExact || this.#look(win)!.layer !== 'over');
    };
    return (this.#manner.isExact ? this.#order : this.#use).last(isFine) ?? NONE;
  }
  /** `isPicked`: by the window manager, as the next one. It does not raise that. */
  #goes(win: Win, isPicked = false): void {
    this.#use.goes(win, isPicked);
    [this.#isAstray, this.#isPicking, this.#acted] = [false, false, -Infinity];
    this.#filled.delete(win);
    if (!isPicked) this.#order.comes(win);
  }
  /** The person wants to be there, and the window manager may not see to it. */
  #visits(win: Win): void {
    const isThere = win === this.#front && !this.#isAway(win) && !this.#isReturning;
    this.#goes(win);
    this.#asks = this.#asks.filter((ask) => ask.win !== win);
    if (!isThere) [this.#owed, this.#isAstray] = [win, true];
  }

  /**
   * The keys go back to where the person is, and that can be nowhere. One thing after the other: what a window manager is
   * asked for on a desktop can come to nothing if it is asked for another one right after that.
   */
  #goesHome(): void {
    // They may be about to be somewhere else. And while nobody has them, the window manager may be about to give them to somebody.
    const isOnTheWay = this.#asks.some((ask) => !ask.isOver && (this.#front === NONE || this.#isPersons(ask)));
    if (!this.#isAstray || this.#isReturning || isOnTheWay || this.#isOpen(this.#front)) return;
    if (++this.#tries > 2 * TRIES) return this.#goes(this.#front);
    const shown = this.#screen.desk;
    const { desk = shown } = this.#order;
    if (this.#home !== NONE && !this.#look(this.#home)) this.#use.goes(this.#next, true);
    if (desk !== undefined && desk !== shown) {
      this.#orders.push({ do: 'go', desk });
      // The window manager lets one of them have the keyboard there.
      return this.#returns({ wins: this.#everything, desk });
    }
    const owed = this.#owed !== undefined && this.#look(this.#owed) ? this.#owed : undefined;
    this.#owed = undefined;
    const win = owed ?? this.#home;
    this.#order.touches(win);
    this.#orders.push({ do: 'use', win });
    if (owed !== undefined) this.#orders.push({ do: 'activate', win });
    this.#returns({ wins: [win] }, () => {
      // It can have been there before.
      if (this.#front === this.#home) this.#isAstray = false;
      if (!this.#isAstray || win !== this.#home || !this.#isElsewhere(win)) return;
      // They wanted that one, and this window manager does not show its desktop. So they stay where they are.
      this.#isUsedElsewhere(win);
      this.#isAstray = this.#front !== this.#home;
    });
  }
  /**
   * One window manager gives the keyboard to the window that had it when this desktop was left. If that is away by now,
   * nobody gets it. Without that window it would be the highest.
   */
  #fallsBack(): void {
    if (this.#isMoving) return;
    const isWanted = this.#manner.isExact && this.#gone !== undefined && this.#wanted.some(this.#isAway);
    [this.#gone, this.#wanted, this.#lost] = [undefined, [], NONE];
    if (!isWanted) return;
    this.#goes(this.#next, true);
    this.#isAstray = this.#home !== this.#front;
  }
  get #everything(): readonly Win[] {
    return this.#screen.all.map(({ win }) => win);
  }
  #returns(bringing: Bringing, then = (): void => {}): void {
    this.#bringing = [...this.#bringing, bringing];
    this.#settles(() => {
      this.#bringing = this.#bringing.filter((one) => one !== bringing);
      then();
    });
  }
  /** It can be seen as soon as that desktop is shown. */
  #isShown(win: Win, desk: number | undefined): boolean {
    const its = this.#look(win);
    return its !== undefined && !its.isHidden && (its.desk ?? desk) === desk;
  }
  #isSeen = (win: Win, desk: number | undefined): boolean => this.#isShown(win, desk) && !this.#isAway(win);

  /** When nothing is on its way, all that is on the screen is known. */
  #tidies(): void {
    if (this.#isMoving || this.#held.size + this.#asks.length > 0) return;
    this.#tries = 0;
    this.#sinksAgain();
    this.#order.sees(this.#screen, this.#isAway, () => false);
    this.#order.rests(this.#screen, this.#isAway);
    // A window of Chrome that gets the keyboard for that while a page asks may never get a letter from it.
    const uses = this.#isAsking ? [] : this.#use.tidies();
    for (const { win } of uses) this.#order.touches(win);
    const orders = uses.length > 0 ? [] : this.#order.tidies(this.#screen, this.#front, this.#isAway);
    this.#orders.push(...uses, ...orders);
    for (const order of orders) if (order.do === 'call') this.#isMarked(order.win);
    if (uses.length > 0) this.#returns({ wins: uses.map(({ win }) => win) });
    else if (orders.length === 0) this.#sinksLeft();
    // If nobody has the keyboard, a window manager can take that for a reason to give it to somebody.
    else if (this.#front === NONE) this.#returns({ wins: this.#everything });
  }

  #tells(): void {
    const home = this.#home;
    // They can want one and not get it.
    if (home === this.#front && this.#isChrome(home)) {
      if (home !== this.#persons.last) this.#persons.isLast(home);
      this.#led.delete(home);
    }
    if (this.#windows) this.#tellsPersons();
    const isUsed = this.#windows?.some(({ use }) => use) === true;
    const isNeeded = this.#agents.size > 0 || isUsed || this.#led.size > 0 || this.#use.isOwed;
    if (isNeeded !== this.#isNeeded) this.#orders.push({ do: 'stay', isNeeded });
    this.#isNeeded = isNeeded;
    for (const win of this.#agents) {
      const mark = { win, isKnown: this.#known.has(win), isLeft: this.#left.has(win) };
      const now = JSON.stringify(mark);
      if (now !== this.#marks.get(win)) this.#orders.push({ do: 'mark', ...mark });
      this.#marks.set(win, now);
    }
  }

  /** Once all that the extension sees have a name, it sees none of the others. */
  #tellsPersons(): void {
    const others = this.#unnamed.length > 0 ? [null] : [];
    const persons = this.#persons.all;
    const windows = persons.flatMap((win) => this.#ids.get(win) ?? others);
    const { desk: shown } = this.#order;
    const deskOf = (look: Look | undefined): number | undefined => (look && this.#order.deskOf(look)) ?? shown;
    const isHere = (win: Win): boolean => deskOf(this.#look(win)) === shown && !this.#isAway(win);
    const here = [...this.#ids].flatMap(([win, window]) => (isHere(win) ? [window] : []));
    // What it wants in front it takes for the last one, and it is not known yet for whom.
    const led = [...new Set([...this.#led, ...this.#asks.map(({ win }) => win)])].flatMap(
      (win) => this.#ids.get(win) ?? [],
    );
    const now = JSON.stringify([persons, windows, here, led]);
    if (now !== this.#told) this.#orders.push({ do: 'tell', persons, windows, here, led });
    this.#told = now;
  }

  // ---- what is on the screen

  #sees(screen: Windows): void {
    for (const { win, isFull } of this.#screen.all) {
      const now = screen.all.find((look) => look.win === win);
      if (!now) this.#isGone(win);
      else if (!now.isFull) this.#filled.delete(win);
      else if (!isFull && win !== this.#home) this.#filled.add(win);
    }
    const { desk: wasShown, all: were } = this.#screen;
    const last = this.#front === NONE ? this.#lost : this.#front;
    // It can have got the keyboard before it is shown.
    const isComing = this.#look(last) !== undefined && !this.#isShown(last, wasShown);
    this.#screen = screen;
    if (screen.desk !== wasShown) {
      if (this.#agents.has(last) && !this.#look(last)?.isHidden) this.#left.add(last);
      this.#wanted = [...this.#left].filter((win) => this.#look(win)?.desk === screen.desk);
      for (const win of this.#wanted) this.#left.delete(win);
    }
    if (last !== NONE && !isComing && !this.#isShown(last, screen.desk)) {
      if (this.#front !== NONE) this.#hasKeys(NONE);
      // They did not go to nowhere, there is no other one. A new one that nobody knows yet can be.
      else if (this.#home === NONE) this.#use.goes(NONE, true);
      [this.#gone, this.#lost] = [last, NONE];
    }
    if (screen.desk !== wasShown && !this.#isShownByUs(screen.desk)) {
      this.#order.goes(screen.desk);
      if (this.#front === NONE) this.#gone ??= NONE;
      if (!this.#isSeen(this.#home, screen.desk)) this.#goes(NONE, true);
      // Next a window there gets the keyboard, and only then comes what an app wanted meanwhile, if nothing came of that yet.
      for (const ask of this.#asks)
        if (!ask.isGranted && this.#look(ask.win)?.calls === ask.was.calls) ask.after = 'front';
    }
    for (const win of screen.agents) this.#agents.add(win);
    for (const look of screen.all) {
      const { win, calls, desk, isChrome, isQuiet } = look;
      const was = were.find((one) => one.win === win);
      // One that is to be in front counts as used from when Chrome shows it.
      if (!was && isChrome && !isQuiet) this.#chromes.uses(win);
      if (this.#isNew(win) || this.#isAway(win)) continue;
      if (!was) {
        // One that was closed can have had the same number.
        this.#use.forgets(win);
        this.#use.comes(win);
        this.#use.isQuiet(win);
      } else if (desk !== was.desk && !this.#isBrought(win) && !this.#renewed.has(win)) this.#use.isSent(win);
      const isCalling = calls && was?.calls === false;
      const isTheirs = !this.#isBrought(win) && !this.#order.isTouched(win);
      if (was && JSON.stringify(look) !== JSON.stringify(was)) this.#order.changes(look, was);
      if (isCalling && this.#manner.isCallUse && isTheirs) this.#isUsedElsewhere(win);
    }
    this.#order.sees(screen, this.#isAway, (win) => this.#freed.has(win) || this.#renewed.has(win));
  }
  /** The desktop of a window that is to come in front can be shown for that. If it was not that, the person went there. */
  #isShownByUs(desk: number | undefined): boolean {
    const isThere = (win: Win): boolean => this.#look(win)?.desk === desk;
    const isAsked = this.#asks.some((ask) => !ask.isOver && ask.after !== 'desk' && isThere(ask.win));
    return (
      (isAsked && this.#manner.isGoing) || this.#bringing.some((one) => one.desk === desk || one.wins.some(isThere))
    );
  }
  #isGone(win: Win): void {
    for (const some of [this.#agents, this.#known, this.#left, this.#marks, this.#sunk]) some.delete(win);
    for (const some of [this.#fresh, this.#held, this.#coming, this.#freed, this.#lifted, this.#beliefs, this.#filled])
      some.delete(win);
    this.#led.delete(win);
    const window = this.#ids.get(win);
    if (window !== undefined) this.#past.add(window);
    this.#ids = new Map([...this.#ids].filter(([one]) => one !== win));
    this.#use.isGone(win);
    for (const some of [this.#persons, this.#chromes]) some.closes(win);
    this.#asks = this.#asks.filter((ask) => ask.win !== win);
  }

  // ---- the agents' windows

  /** Nobody but its agent has to do with it, or that is not known yet. */
  #isAway = (win: Win): boolean => this.#held.has(win) || (this.#agents.has(win) && this.#sunk.has(win));

  #sink(win: Win, times = 1): void {
    this.#sunk.set(win, times);
    this.#orders.push({ do: 'sink', win });
  }
  /** In a page of an agent it was the person if they pressed something there and no agent did after that. */
  #whose({ of, at, last }: Reason): Whose {
    if (!last) return of;
    // With the keyboard, if they are there.
    const isHere = last.seenIn.some(({ window, until }) => until === undefined && this.#canBe(window, this.#home));
    return this.#hasClicked(last, at) || (isHere && last.since === undefined) ? 'person' : of;
  }
  #hasClicked({ since = -Infinity, seenIn }: LastInput, by: number): boolean {
    const isIn = (click: Click, window: WindowId): boolean =>
      click.window === undefined ? this.#canBe(window, click.win) : click.window === window;
    return this.#clicks.some((click) => {
      const isLast = click.at >= since && click.at <= by && by - click.at <= PRESS_MS;
      return isLast && seenIn.some(({ window, until = Infinity }) => isIn(click, window) && click.at <= until);
    });
  }
  #holds(win: Win): void {
    this.#held.add(win);
    this.#orders.push({ do: 'hold', win });
  }
  /** If it is the person's, it would be in front now, and so they are there. The one in front can come over all others again. */
  #isDue(win: Win, isRaised = !this.#manner.isIdle): void {
    const isNew = this.#isNew(win);
    if (!isNew && win !== this.#home) return;
    this.#use.goes(win);
    if (!isNew && isRaised) this.#order.comes(win);
  }
  #isElsewhere(win: Win): boolean {
    const desk = this.#look(win)?.desk;
    return win !== this.#front && desk !== undefined && desk !== this.#screen.desk;
  }
  /** `calls`: it is about to ask for attention. */
  #isUsedElsewhere(win: Win, calls = false): void {
    if (!this.#isElsewhere(win)) return;
    this.#use.isUsedThere(win);
    const look = this.#look(win)!;
    this.#order.comes(win, { ...look, calls: look.calls || calls });
  }
  #isNew = (win: Win): boolean => this.#held.has(win) || this.#freed.has(win);
  /** It is the person's. */
  #frees(win: Win): void {
    this.#fresh.delete(win);
    this.#persons.opens(win);
    if (!this.#held.delete(win)) return;
    this.#asks = this.#asks.filter((ask) => ask.win !== win);
    this.#orders.push({ do: 'rise', win });
    this.#freed.add(win);
  }
  /** The window manager can have got it while it was held back. It has let go of it by now. */
  #owes(): void {
    if (this.#isMoving) return;
    for (const look of this.#screen.all) {
      const { win } = look;
      if (!this.#use.has(win) || !this.#freed.delete(win)) continue;
      // The window manager did not want it in front, or the person does not any more.
      const isQuiet = look.isQuiet || look.calls || look.isHidden;
      const lifted = look.isQuiet ? this.#lifted.get(win) : undefined;
      const isAmong = (one: Win | undefined): boolean => one !== undefined && this.#look(one)?.layer === undefined;
      const under = isAmong(lifted) ? lifted : undefined;
      const front = isAmong(this.#front) ? this.#front : undefined;
      this.#order.isNew(look, isQuiet, this.#use.since(win), under, front);
      this.#orders.push({ do: 'renew', win, under });
      const both = under === undefined ? [win] : [win, under];
      for (const one of both) this.#renewed.add(one);
      this.#settles(() => {
        for (const one of both) this.#renewed.delete(one);
      });
      if (this.#manner.isByApp) this.#use.comes(win, under);
      if (isQuiet) this.#use.isQuiet(win, under);
      // If not, they have left that desktop since.
      else if (this.#isShown(win, this.#screen.desk)) [this.#owed, this.#isAstray] = [win, true];
    }
  }

  /** An agents' window is away until the person goes there. */
  #sinks(): void {
    const home = this.#home;
    for (const win of this.#agents) {
      if (win !== home) {
        if (!this.#sunk.has(win) && !this.#known.has(win)) this.#sink(win);
        continue;
      }
      this.#known.add(win);
      if (this.#sunk.delete(win)) this.#orders.push({ do: 'rise', win });
    }
  }
  /**
   * And again as soon as nobody can see it go down. When they come from one of the agents' windows to another, they can want
   * to go back. On another desktop it stays as they left it.
   */
  #sinksLeft(): void {
    if (this.#agents.has(this.#home)) return;
    const stack = this.#stack;
    const isLowest = (win: Win): boolean =>
      stack.includes(win) && stack.slice(0, stack.indexOf(win)).every((one) => this.#agents.has(one));
    for (const win of this.#known) {
      const { isHidden, calls } = this.#look(win) ?? {};
      // They can have asked for one of another desktop, and the window manager only marked it.
      if (!isLowest(win) && (!isHidden || calls)) continue;
      this.#known.delete(win);
      this.#sink(win);
      this.#orders.push({ do: 'renew', win, under: undefined });
      this.#persons.closes(win);
      this.#use.forgets(win);
    }
  }
  /**
   * The window manager can have read what a new one is to do before we had written it there, and some let one that they do
   * not bring in front ask for attention. And the person can put a window of theirs under all others too.
   */
  #sinksAgain(): void {
    const stack = this.#stack;
    const lowest = stack.findIndex((win) => !this.#isAway(win));
    const floats = lowest < 0 ? [] : stack.slice(lowest).filter(this.#isAway);
    const calling = this.#screen.all.filter(({ calls }) => calls).map(({ win }) => win);
    for (const [win, before] of this.#sunk) {
      const times = floats.includes(win) || calling.includes(win) ? before + 1 : 0;
      if (times === 0) this.#sunk.set(win, 0);
      if (times === 0 || times > TRIES) continue;
      this.#sink(win, times);
    }
  }
  /** All that can be seen, the lowest first. */
  get #stack(): readonly Win[] {
    const { all, desk: shown } = this.#screen;
    return all.filter(({ desk, isHidden }) => (desk ?? shown) === shown && !isHidden).map(({ win }) => win);
  }

  // ---- where agents work in the person's windows

  #isChrome = (win: Win): boolean => this.#look(win)?.isChrome === true;
  /** It is this one, as far as anybody knows. */
  #canBe(window: WindowId, win: Win): boolean {
    if (this.#ids.has(win)) return this.#ids.get(win) === window;
    return this.#isChrome(win) && ![...this.#ids.values()].includes(window);
  }
  /** Those that the extension sees and that nobody could find yet. */
  get #unnamed(): readonly Seen[] {
    const named = new Set(this.#ids.values());
    return (this.#windows ?? []).filter(({ window }) => !named.has(window) && !this.#past.has(window));
  }
  /** It is theirs, or they use a tab there. */
  #hasAgents = (win: Win): boolean =>
    this.#agents.has(win) || this.#windows?.some(({ window, use }) => use && this.#ids.get(win) === window) === true;
  /** Where agents use the tab in front. */
  get #used(): readonly Win[] {
    const used = new Set((this.#windows ?? []).flatMap(({ window, use }) => (use === 'front' ? [window] : [])));
    return [...this.#ids].flatMap(([win, window]) => (used.has(window) ? [win] : []));
  }
  /**
   * Chrome believes that a window has the keyboard as long as nothing takes it from there. When the window of the agents opens
   * it lifts the last one that was used, if it is still in use. So before that it gets to know better of all.
   */
  #leads(): void {
    // The new ones would make all others count wrong.
    const isOpen = this.#unnamed.length > 0 && this.#fresh.size > 0;
    if (this.#unnamed.length > 0 && !isOpen)
      this.#ids = namesOf(this.#unnamed, this.#everything.filter(this.#isChrome), this.#ids);
    // It can have opened while no helper was there.
    const ours = this.#windows?.find(({ isOurs }) => isOurs)?.window;
    for (const [win, window] of this.#ids) if (window === ours && !this.#isNew(win)) this.#agents.add(win);
    this.#knowsEarlier();
    const isAsking = this.#windows?.some((window) => window.isAsking) === true;
    const isAnswered = this.#isAsking && !isAsking;
    this.#isAsking = isAsking;
    this.#isDeaf ||= isAnswered;
    const wanted = this.#isOpening ? [] : this.#used;
    for (const win of this.#beliefs.keys()) if (!wanted.includes(win)) this.#doubts(win);
    if (this.#isOpening) {
      // One that Chrome wanted in front without success is in use too.
      const known = this.#isStale ? [...this.#chromes.inUse, ...this.#used] : this.#chromes.inUse;
      for (const win of new Set(known)) if (win !== this.#front) this.#doubts(win);
    }
    const doubtedAt = (win: Win): number =>
      this.#windows?.find(({ window }) => window === this.#ids.get(win))?.doubtedAt ?? 0;
    for (const win of wanted) {
      const isLost = doubtedAt(win) > (this.#beliefs.get(win)?.doubtedAt ?? 0);
      if (!isAnswered && !this.#isStale && !isLost) continue;
      this.#knowsBetter(win);
      // The page that asked gets the keyboard again only after its window had it and lost it.
      if (isAnswered) this.#doubts(win);
    }
    this.#isStale = false;
    for (const win of isAsking ? [] : wanted) {
      if (this.#beliefs.has(win)) continue;
      const belief = { isSure: false, isAgain: this.#doubted.delete(win), doubtedAt: doubtedAt(win) };
      this.#beliefs.set(win, belief);
      // One that has the keyboard hears nothing of this.
      if (win !== this.#front) this.#chromes.uses(win);
      this.#saysTo(win, 'believe', () => (belief.isSure = true));
    }
    if (isOpen || this.#unheard > 0) return;
    for (const id of this.#waiting) this.#orders.push({ do: 'ready', id });
    this.#waiting = [];
  }
  /** What Chrome said before this was there. */
  #knowsEarlier(): void {
    for (const { window, lastAt } of this.#windows ?? []) {
      const [win] = [...this.#ids].find(([, its]) => its === window) ?? [];
      if (win === undefined) continue;
      // Nobody knows any more what of that was because of agents.
      if (!this.#isFirst && !this.#chromes.all.includes(win)) this.#led.add(win);
      this.#chromes.wasUsed(win, lastAt);
      if (!this.#agents.has(win)) this.#persons.wasUsed(win, this.#isFirst ? lastAt : 0);
    }
  }
  /** Those of which Chrome has said since that they are the last one, the latest last. */
  get #named(): readonly Seen[] {
    const named = (this.#windows ?? []).filter(({ lastAt }) => lastAt > this.#heard);
    return named.toSorted((one, other) => one.lastAt - other.lastAt);
  }
  /**
   * Chrome is right about which one is the last one, whatever happened. Also when a page asked something, of which nobody else
   * hears. But it says so later.
   */
  #compares(): void {
    // Nobody can tell yet which one a new one is.
    const isKnown = this.#windows !== undefined && this.#fresh.size === 0;
    if (this.#isComparing || !isKnown || this.#isCompared) return;
    this.#isComparing = true;
    const [until, stirs] = [this.#chromes.asks(), this.#stirs];
    this.#after('chrome', () =>
      this.#after('extension', () => {
        this.#isComparing = false;
        if (this.#fresh.size > 0) return;
        this.#compared = stirs;
        const winOf = (one: Seen | undefined): Win | undefined =>
          [...this.#ids].find(([, window]) => window === one?.window)?.[0];
        const named = this.#named.flatMap((one) => winOf(one) ?? []);
        this.#heard = Math.max(this.#heard, ...this.#named.map(({ lastAt }) => lastAt));
        const last = winOf(this.#windows?.find(({ isLast }) => isLast));
        this.#chromes.isSaid(until, named, last);
        // Something in a page of theirs can have been the reason.
        for (const win of named) if (win !== this.#home && this.#hasAgents(win)) this.#leadsTo(win);
        this.#forgets();
      }),
    );
  }
  get #isCompared(): boolean {
    return this.#compared === this.#stirs && this.#named.length === 0 && !this.#chromes.isOpen;
  }
  #leadsTo(win: Win): void {
    this.#led.add(win);
    this.#stirs++;
  }
  /** Chrome has them in the same order again, as far as that is because of agents. */
  #forgets(): void {
    if (this.#chromes.isOpen) return;
    const [theirs, its] = [this.#persons.all, this.#chromes.all];
    const isAhead = (win: Win): boolean => {
      const before = theirs.includes(win) ? theirs.slice(0, theirs.indexOf(win)) : theirs;
      return before.some((other) => its.indexOf(win) < its.indexOf(other));
    };
    for (const win of this.#led) if (!isAhead(win)) this.#led.delete(win);
  }
  /**
   * Chrome shows the person only what a page asks in the window that it takes for the last one used. For any other page it
   * answers no by itself. Other extensions go by that window too. So it is the one where they are.
   */
  #reminds(): void {
    if (this.#isAsking || this.#isMoving || this.#fresh.size + this.#freed.size + this.#asks.length > 0) return;
    if (this.#isComparing || !this.#isCompared) return;
    const win = this.#front;
    // If it takes another one for the last one again after that, it has its reasons, such as something that a page asked.
    const isNew = this.#reminded < this.#compared && this.#isNeeded;
    const isWrong = this.#isDeaf || (isNew && this.#chromes.last !== win);
    [this.#isDeaf, this.#reminded] = [false, this.#compared];
    if (win !== this.#home || !this.#isChrome(win) || this.#isAway(win) || !isWrong) return;
    this.#chromes.leaves(win);
    this.#chromes.uses(win);
    this.#saysTo(win, 'learn');
  }
  #saysTo(win: Win, what: 'believe' | 'doubt' | 'learn', then = (): void => {}): void {
    if (win !== this.#home) this.#leadsTo(win);
    this.#orders.push({ do: what, win });
    this.#unheard++;
    this.#after('chrome', () => {
      this.#unheard--;
      then();
    });
  }
  /** If it does not believe that by now, it does for a moment. */
  #doubts(win: Win): void {
    this.#beliefs.delete(win);
    if (win !== this.#front) {
      this.#chromes.uses(win);
      this.#chromes.leaves(win);
    }
    this.#saysTo(win, 'doubt');
  }
  #knowsBetter(win: Win): void {
    if (!this.#beliefs.delete(win)) return;
    this.#doubted.add(win);
    if (win !== this.#front) this.#chromes.leaves(win);
  }

  #asked(win: Win, at: number | undefined): void {
    // Only of the windows of Chrome somebody can say more.
    const look = this.#look(win);
    if (!look?.isChrome) return this.#isDue(win);
    // Of one that the extension does not see, Chrome does not say whether that counts.
    if (this.#ids.has(win)) this.#chromes.canBeInUse(win);
    else this.#chromes.uses(win);
    this.#stirs++;
    const same = this.#asks.find((one) => one.win === win && one.isGoing);
    if (same) return this.#follows(same);
    const used = this.#windows?.find(({ window, use }) => use && this.#canBe(window, win));
    const isLikely = !this.#isAway(win) && !used;
    if (this.#isNew(win)) this.#isDue(win);
    if (isLikely && this.#isNew(win)) return;
    const reason = [...this.#reasons].find(({ window }) => this.#canBe(window, win));
    if (reason) this.#reasons.delete(reason);
    const { isSure = true, isAgain = false } = this.#beliefs.get(win) ?? {};
    // If nobody has the keyboard because of us, of a new window or of another one of these, that is something else.
    const isOurs = this.#isReturning || this.#hasNew || this.#asks.some((one) => !one.isOver && !one.after);
    const isLost = this.#front === NONE && this.#lost !== NONE;
    const was = this.#gone !== undefined ? 'front' : isLost ? 'desk' : undefined;
    const after = isOurs ? undefined : was;
    const ask: Ask = {
      win,
      at,
      acted: this.#acted,
      isInChrome: this.#isChrome(this.#home),
      from: this.#home,
      isLikely,
      was: look,
      after,
      told: reason?.of,
      last: undefined,
      isKnowing: this.#isOpening ? this.#used.includes(win) : isAgain && !isSure,
      isGranted: false,
      isGoing: true,
      times: 0,
      isOver: false,
    };
    this.#asks = [...this.#asks, ask];
    this.#after('chrome', () => void (ask.isGoing = false));
    this.#follows(ask);
  }
  /** The window manager comes to it, and the extension is asked for the reason. */
  #follows(ask: Ask): void {
    const times = ++ask.times;
    ask.isGranted ||= ask.win === this.#front;
    ask.isOver = false;
    this.#order.isAsked(ask.win);
    const isLast = (): boolean => ask.times === times;
    this.#settles(() => isLast() && this.#isDone(ask));
    const hears = (last: LastInput | undefined): void => {
      ask.last = last;
      this.#settles(() => isLast() && this.#answers(ask));
    };
    this.#after('extension', hears, this.#ids.get(ask.win));
  }
  /**
   * If nobody said why Chrome wants that one, whoever did something last was the reason. The person has to do something for it
   * too, in a page that can bring it up or outside of all windows.
   */
  #isPersons = ({ win, at, acted, isInChrome, told, last, isKnowing }: Ask): boolean => {
    if (told) return told === 'person';
    const { since } = last ?? {};
    const hasActed = at !== undefined && at - acted <= ACTS_MS && acted >= (since ?? -Infinity);
    if (hasActed || (last && at !== undefined && this.#hasClicked(last, at))) return true;
    if (since !== undefined || this.#isAway(win) || isKnowing) return false;
    const isUsed = this.#windows?.some(({ window, use }) => use === 'front' && this.#canBe(window, win));
    return !isUsed || isInChrome || at === undefined;
  };
  /** It is not known yet whether they are there, or on the way there, because they wanted to be. */
  #isOpen = (at: Win): boolean =>
    this.#asks.some((ask) => {
      const { win, isLikely, isOver } = ask;
      return isLikely && (win === at || (at === NONE && !isOver)) && this.#isPersons(ask);
    });
  /** The window manager is through with it. One only marks a window of another desktop. */
  #isDone(ask: Ask): void {
    ask.isOver = true;
    if (!ask.isGranted && !ask.was.calls) this.#isMarked(ask.win);
  }
  /** And from then on it takes that for the one used last there. */
  #isMarked(win: Win): void {
    if (this.#manner.isCallUse && this.#isElsewhere(win)) this.#use.gets(win);
  }
  /** Everybody has told all that they know. If an agent was the reason, all is put right as soon as nothing is on its way. */
  #answers(ask: Ask): void {
    const { win, from, was, isGranted } = ask;
    const [isOpen, isPersons] = [this.#asks.includes(ask), this.#isPersons(ask)];
    this.#asks = this.#asks.filter((one) => one !== ask);
    if (!isPersons && win !== this.#home) this.#leadsTo(win);
    if (!isOpen || !isPersons || this.#filled.has(win) || from !== this.#home) return;
    if (from === win) return this.#isDue(win);
    // One that is away got nothing.
    if (isGranted || this.#isAway(win)) return this.#visits(win);
    if (this.#manner.isCallUse && !was.calls) this.#isUsedElsewhere(win, true);
    else this.#order.isFine(win);
  }
}
