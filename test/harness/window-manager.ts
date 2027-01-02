// Three window managers on the X server of x11-imitation.ts, as far as the keyboard, the order of the windows and the look of
// each go. Each does what the real one does, in the same parts and in the same order. That is with the usual settings and
// with windows that do not cover each other. test/system/window-managers.ts holds this against the real ones.
//
// None has the keyboard in its hands. It asks the server to send it somewhere, and hears later where it went.
import { NONE, type Win } from '../../src/core/names.ts';
import {
  type Call,
  calls,
  DESK,
  EVERY_DESK,
  LIST,
  type Message,
  ROOT,
  type Server,
  SHOWN_DESK,
  STACK,
  STATE,
  USER_TIME,
  WM_STATE,
} from './x11-imitation.ts';

export interface Shown {
  /** Windows of the same app stay together in some things. */
  readonly app: number;
  readonly desk: number;
  readonly isHidden: boolean;
  /** Always over the others, or under them. */
  readonly layer: 'over' | 'under' | undefined;
  /** It asks for attention. */
  readonly calls: boolean;
  /** Its app wants somebody to look there. Only one of them shows that in the same way, and only at times. */
  readonly isUrgent: boolean;
  readonly takesKeys: boolean;
}
type Wins = readonly Win[];
/** The browser draws the upper end of its windows itself. The others have a title bar of the window manager's. */
export const BROWSER_APP = 0;
/** And so have its popups. */
export const POPUP = 'pop-up';
export const ROLE = 'WM_WINDOW_ROLE';

const STATES = ['HIDDEN', 'ABOVE', 'BELOW', 'DEMANDS_ATTENTION', 'FOCUSED'] as const;
type State = (typeof STATES)[number];
/** The lowest first. */
const LAYERS: readonly Shown['layer'][] = ['under', undefined, 'over'];
const without = (wins: Wins, win: Win): Wins => wins.filter((one) => one !== win);

export abstract class WindowManager {
  abstract readonly name: string;
  server: Server;
  /** One of them does not do all that apps ask for. That is the only thing that is left open here. */
  saysNo = (): boolean => false;
  desk = 0;
  /** It has the keyboard, as far as this one knows. */
  front: Win = NONE;
  windows: ReadonlyMap<Win, Shown> = new Map();
  /** These are on the screen. */
  protected visible: ReadonlySet<Win> = new Set();
  /** The lowest first, whatever their layers are. */
  protected order: Wins = [];
  /** The one used last is the last. */
  protected all: Wins = [];
  /** What it still has to do. */
  private parts: Call<Server>[] = [];
  /** And of the last message, when it is through with what came of the first part of that. */
  protected rest: Call<WindowManager> | undefined;
  /** Windows that are none of an app, such as a panel. One of them counts these too. */
  others = 0;

  constructor(server: Server) {
    this.server = server;
    server.write(ROOT, SHOWN_DESK, [0]);
    server.write(ROOT, STACK, []);
  }
  copy(): this {
    const its = { server: this.server.copy(), parts: [...this.parts] };
    return Object.assign(Object.create(Object.getPrototypeOf(this)), this, its);
  }
  get isBusy(): boolean {
    return this.parts.length + this.server.toManager.length > 0;
  }
  /** One part of what it has to do, or the next message. */
  step(tells?: (message: Message) => void): void {
    const part = this.parts.shift();
    if (part) return calls(this.server, part);
    const message = this.server.toManager.shift();
    if (!message) return;
    tells?.(message);
    const { does, about = NONE, stamp, follows } = message;
    if (this.knows(about)) {
      this.comesTo(stamp);
      if (does) calls<WindowManager>(this, does);
    }
    const { rest } = this;
    if (!rest) return follows?.(this);
    this.rest = undefined;
    this.parts.push(['wishes', rest, NONE, follows]);
  }
  protected comesTo(_stamp: number | undefined): void {}

  /** The lowest first. */
  get stack(): Wins {
    return LAYERS.flatMap((layer) => this.order.filter((win) => this.at(win).layer === layer));
  }
  /** What Alt+Tab shows: the one used last comes first. */
  get used(): Wins {
    return this.all.filter((win) => this.isHere(win) && this.at(win).takesKeys).toReversed();
  }
  knows(win: Win): boolean {
    return win === NONE || this.windows.has(win);
  }
  isHere(win: Win): boolean {
    const desk = this.windows.get(win)?.desk;
    return desk === this.desk || desk === EVERY_DESK;
  }
  isSeen(win: Win): boolean {
    return this.isHere(win) && !this.at(win).isHidden;
  }
  protected at(win: Win): Shown {
    return this.windows.get(win)!;
  }
  protected rank(win: Win): number {
    return LAYERS.indexOf(this.at(win).layer);
  }

  // ---- what it does on the screen

  protected gives(win: Win, stamp?: number): void {
    this.parts.push(['gives', win, stamp]);
  }
  protected shows(win: Win): void {
    this.visible = new Set(this.visible).add(win);
    this.parts.push(['shows', win]);
  }
  /** With its frame, and mostly that goes first. */
  protected hides(win: Win, isFirst = false): void {
    this.visible = new Set([...this.visible].filter((one) => one !== win));
    this.parts.push(['hides', win, isFirst]);
  }
  protected writesShownDesk(): void {
    this.parts.push(['write', ROOT, SHOWN_DESK, [this.desk]]);
  }
  protected writesStack(): void {
    this.parts.push(['write', ROOT, STACK, this.stack]);
  }
  protected writesList(): void {
    this.parts.push(['write', ROOT, LIST, [...this.windows.keys()]]);
  }
  protected writesDesk(win: Win): void {
    this.parts.push(['write', win, DESK, [this.at(win).desk]]);
  }
  protected writesKind(win: Win, isIconic: boolean): void {
    this.parts.push(['write', win, WM_STATE, [isIconic ? 3 : 1]]);
  }
  /** All of it anew, whatever others wrote there. `_about`: this can have changed. */
  protected writesState(win: Win, ..._about: readonly State[]): void {
    if (this.windows.has(win)) this.writesStates(win, this.statesOf(win));
  }
  protected writesStates(win: Win, states: readonly string[]): void {
    this.parts.push(['write', win, STATE, states.map((state) => `${STATE}_${state}`)]);
  }
  protected statesOf(win: Win): readonly string[] {
    const { isHidden, layer, calls } = this.at(win);
    const isTrue: Readonly<Record<State, boolean>> = {
      HIDDEN: isHidden,
      ABOVE: layer === 'over',
      BELOW: layer === 'under',
      DEMANDS_ATTENTION: calls,
      FOCUSED: win === this.front && this.saysFront,
    };
    return STATES.filter((state) => isTrue[state]);
  }
  protected readonly saysFront: boolean = true;

  // ---- what it keeps in mind

  protected turns(win: Win, change: Partial<Shown>): void {
    this.windows = new Map(this.windows).set(win, { ...this.at(win), ...change });
  }
  /** No longer or for the first time, and only then it writes that. */
  protected calls(win: Win, calls: boolean): void {
    if (this.at(win).calls === calls) return;
    this.turns(win, { calls });
    this.writesState(win, 'DEMANDS_ATTENTION');
  }
  protected isUsed(win: Win): void {
    this.all = [...without(this.all, win), win];
  }
  protected isUsedFirst(win: Win): void {
    this.all = [win, ...without(this.all, win)];
  }
  /** For a test in which the order of use must be one that can be seen: the highest was used last, and no hidden one was. */
  isUsedAsStacked(stack = this.stack): void {
    const wins = stack.filter((win) => this.all.includes(win));
    for (const win of wins.filter((one) => !this.at(one).isHidden)) this.isUsed(win);
    for (const win of wins.filter((one) => this.at(one).isHidden).toReversed()) this.isUsedFirst(win);
    if (this.front !== NONE) this.isUsed(this.front);
  }
  /** For a test of what comes only of what can be seen: one of them remembers where each would stand without layers. */
  standsAsSeen(): void {
    this.order = this.stack;
  }
  /** The same for the order of use: one of them takes a window of another desktop for used later than the one in front. */
  isUsedAsSeen(): void {
    if (this.front !== NONE) this.isUsed(this.front);
  }
  /** For a test in which its app stops asking for attention, and the mark that came of it stays. */
  overlooks(win: Win): void {
    this.turns(win, { isUrgent: false });
  }
  /** For a test in which only the other one had this window all the time. */
  remembersAs(_other: WindowManager, _win: Win): void {}
  protected raises(win: Win): void {
    this.order = [...without(this.order, win), win];
    this.writesStack();
  }
  /** As the app made it. */
  protected takes(win: Win, app: number): void {
    const { server, desk } = this;
    const states = server.states(win);
    const layer = states.includes('ABOVE') ? 'over' : states.includes('BELOW') ? 'under' : undefined;
    const calls = states.includes('DEMANDS_ATTENTION');
    const its = { app, desk, isHidden: false, layer, calls, ...this.hints(win) } as const;
    this.windows = new Map(this.windows).set(win, its);
  }
  private hints(win: Win): Pick<Shown, 'takesKeys' | 'isUrgent'> {
    return { takesKeys: this.server.takesKeys(win), isUrgent: this.server.isUrgent(win) };
  }
  /** The app does not want the keyboard for it now. */
  protected isQuiet(win: Win): boolean {
    return this.server.read(win, USER_TIME)?.[0] === 0;
  }
  /** As if it had never been there. */
  forgets(win: Win): void {
    this.windows = new Map([...this.windows].filter(([one]) => one !== win));
    this.visible = new Set([...this.visible].filter((one) => one !== win));
    this.order = without(this.order, win);
    this.all = without(this.all, win);
    if (win === this.front) this.front = NONE;
    this.writesList();
    this.writesStack();
  }

  // ---- what it hears

  /** The keyboard went from there to there, whoever did that. */
  abstract hears(from: Win, to: Win): void;
  /** This one had it and cannot be seen any more, and so nobody has it. */
  abstract loses(from: Win): void;
  accepts(win: Win): void {
    if (this.windows.has(win)) this.turns(win, this.hints(win));
  }
  /** Somebody wrote its state. */
  reads(_win: Win): void {}

  // ---- what others want of it

  /** Lets it go on. */
  answers(round: number): void {
    this.server.toHelper.push({ is: 'passed', round });
  }
  /** It is new here, and can be gone already. */
  meets(win: Win, app: number): void {
    if (this.server.has(win)) this.opens(win, app);
  }
  protected abstract opens(win: Win, app: number): void;
  abstract closes(win: Win): void;
  /** With a taskbar, and so does the program. */
  abstract wants(win: Win): void;
  /** Its own app wants it in front. */
  abstract asks(win: Win, stamp: number): void;
  /** Under all others of its layer. */
  lowers(win: Win): void {
    this.order = [win, ...without(this.order, win)];
    this.writesStack();
  }
  /** Right over that one, if it does that. */
  putsOver(_win: Win, _other: Win): void {}
  /** Right under that one, if it does that. */
  putsUnder(win: Win, _other: Win): void {
    this.lowers(win);
  }
  abstract sets(win: Win, layer: 'over' | 'under', isOn: boolean): void;
  abstract minimises(win: Win): void;
  abstract marks(win: Win, calls: boolean): void;
  abstract sends(win: Win, desk: number): void;
  abstract goes(desk: number, stamp: number): void;

  // ---- what the person does

  /** The app gets the click after that. */
  hearsPress(win: Win, stamp: number): void {
    this.clicks(win, stamp);
    this.parts.push(['lets', win]);
  }
  protected abstract clicks(win: Win, stamp: number): void;
  switches(times: number, stamp: number): void {
    this.walks(times, stamp);
  }
  /** Round from the one in front, or from the one used first. */
  walks(times: number, stamp: number): void {
    this.server.grabs(true);
    const all = this.all.toReversed();
    const at = all.indexOf(this.front);
    const first = at < 0 ? all.length - 1 : at;
    const round = [...all.slice(first), ...all.slice(0, first)];
    const wins = round.filter((win) => this.used.includes(win));
    this.picked = wins[(this.isListed(round[0]) ? times : times - 1) % wins.length] ?? NONE;
    if (this.picked !== NONE) this.picks(this.picked, stamp);
  }
  /** The last Alt+Tab ended there. */
  picked: Win = NONE;
  protected abstract picks(win: Win, stamp: number): void;
  /** If not, the first step already goes to one of the list. */
  protected isListed(first: Win | undefined): boolean {
    return first !== undefined && this.used.includes(first);
  }
}

class Openbox extends WindowManager {
  readonly name = 'Openbox';
  protected override readonly saysFront = false;

  hears(from: Win, to: Win): void {
    if (from !== NONE) this.front = NONE;
    if (to === NONE || to === this.front || !this.windows.has(to)) return;
    this.front = to;
    this.isUsed(to);
    this.calls(to, false);
  }
  loses(): void {
    this.front = NONE;
    if (!this.server.isComing) this.passesOn();
  }
  private passesOn(isFine?: (win: Win) => boolean): void {
    this.front = NONE;
    this.gives(NONE);
    this.givesNext(isFine);
  }
  private givesNext(isFine = (_win: Win): boolean => true): void {
    const next = this.all.findLast((win) => this.isSeen(win) && this.at(win).takesKeys && isFine(win));
    if (next !== undefined) this.gives(next);
  }

  private writesItsKind(win: Win): void {
    this.writesKind(win, !this.isSeen(win));
  }
  /** Those that are hidden come after all others. */
  protected override isUsed(win: Win): void {
    const others = without(this.all, win);
    const hidden = others.findLastIndex((one) => this.at(one).isHidden);
    this.all = this.at(win).isHidden ? others.toSpliced(hidden + 1, 0, win) : [...others, win];
  }
  /** Right after the one used last, or before it if that one is hidden. */
  private isNew(win: Win): void {
    const others = without(this.all, win);
    const last = others.at(-1);
    if (last === undefined || this.at(last).isHidden) this.isUsed(win);
    else this.all = others.toSpliced(-1, 0, win);
  }
  /** On top, or right under the one in front if that is in the same layer. */
  private stands(win: Win): void {
    const others = without(this.order, win);
    const front = win === this.front ? -1 : others.indexOf(this.front);
    const isUnder = front >= 0 && this.rank(this.front) === this.rank(win);
    this.order = isUnder ? others.toSpliced(front, 0, win) : [...others, win];
    this.writesStack();
  }
  protected opens(win: Win, app: number): void {
    this.takes(win, app);
    this.writesState(win);
    this.isNew(win);
    this.stands(win);
    this.writesDesk(win);
    this.shows(win);
    this.writesItsKind(win);
    this.raises(win);
    if (!this.isQuiet(win) && this.at(win).takesKeys) this.gives(win);
    this.writesList();
  }
  closes(win: Win): void {
    this.forgets(win);
  }
  private restores(win: Win): void {
    if (!this.at(win).isHidden) return;
    this.turns(win, { isHidden: false });
    this.isNew(win);
    this.writesState(win);
    this.shows(win);
    this.writesItsKind(win);
  }
  wants(win: Win): void {
    if (!this.isHere(win)) return this.brightens(win, true);
    this.restores(win);
    this.raises(win);
    if (this.at(win).takesKeys) this.gives(win);
  }
  asks(win: Win): void {
    this.wants(win);
  }
  /** One that asks for attention on another desktop is the one used last there. */
  private brightens(win: Win, calls: boolean): void {
    const isMarked = calls && win !== this.front;
    if (isMarked && !this.at(win).calls && !this.isHere(win)) {
      this.raises(win);
      this.isUsed(win);
    }
    this.calls(win, isMarked);
  }
  marks(win: Win, calls: boolean): void {
    this.brightens(win, calls);
    this.writesState(win);
  }
  override accepts(win: Win): void {
    const was = this.windows.get(win)?.isUrgent;
    super.accepts(win);
    const is = this.windows.get(win)?.isUrgent;
    if (is !== was) this.brightens(win, is!);
  }
  sets(win: Win, layer: 'over' | 'under', isOn: boolean): void {
    const { layer: was } = this.at(win);
    const next = isOn ? layer : was === layer ? undefined : was;
    if (next !== was) {
      this.turns(win, { layer: next });
      this.stands(win);
    }
    this.writesState(win);
  }
  /** All windows of other desktops are hidden for it. */
  minimises(win: Win): void {
    if (!this.isSeen(win)) return;
    this.turns(win, { isHidden: true });
    this.isUsedFirst(win);
    this.writesState(win);
    // One with a title bar flies to the list of windows, and that is only its frame.
    this.hides(win, this.at(win).app !== BROWSER_APP || this.server.read(win, ROLE) === POPUP);
    this.writesItsKind(win);
  }
  sends(win: Win, desk: number): void {
    const { desk: was } = this.at(win);
    if (was === desk) return;
    this.turns(win, { desk });
    this.writesDesk(win);
    if (this.visible.has(win) && !this.isSeen(win)) this.hides(win);
    if (!this.visible.has(win) && this.isSeen(win)) this.shows(win);
    this.writesItsKind(win);
    if (was !== EVERY_DESK) this.raises(win);
  }
  goes(desk: number): void {
    if (desk === this.desk) return;
    this.desk = desk;
    this.writesShownDesk();
    for (const win of this.stack.toReversed())
      if (this.isSeen(win)) {
        this.shows(win);
        this.writesItsKind(win);
      }
    // One that is on all of them only keeps the keyboard. It does not get it.
    const its = this.windows.get(this.front)?.desk;
    if (its === EVERY_DESK) this.givesNext();
    else if (its !== desk) this.passesOn((win) => this.at(win).desk === desk);
    for (const win of this.stack)
      if (this.visible.has(win) && !this.isHere(win)) {
        this.hides(win);
        this.writesItsKind(win);
      }
  }
  protected clicks(win: Win, stamp: number): void {
    if (win === NONE) {
      this.front = NONE;
      return this.gives(NONE, stamp);
    }
    if (this.at(win).takesKeys) this.gives(win, stamp);
    this.raises(win);
  }
  protected picks(win: Win, stamp: number): void {
    this.restores(win);
    this.gives(win, stamp);
    this.raises(win);
  }
  /** It just comes over all of its layer. */
  override putsOver(win: Win, other: Win): void {
    if (this.windows.has(other)) this.raises(win);
  }
}

class Xfwm4 extends WindowManager {
  readonly name = 'Xfwm4';
  /** It asked for the keyboard to go there, and did not hear yet that it went anywhere. */
  private pending: Win = NONE;
  /** The time of the last message that has one. It asks for most things as of then. */
  private clock = 0;
  /** These had the keyboard when their desktop was left. */
  private left: Wins = [];
  /** This one came up last, and does not do that twice in a row. */
  private raised: Win = NONE;

  protected override comesTo(stamp?: number): void {
    this.clock = stamp ?? this.clock;
  }
  override remembersAs(other: Xfwm4, win: Win): void {
    if (other.left.includes(win)) this.left = [...this.left, win];
  }
  private get count(): number {
    return this.windows.size + this.others;
  }
  hears(from: Win, to: Win): void {
    if (from !== NONE && from === this.front) this.isFront(NONE);
    if (to === NONE || to === this.front || !this.visible.has(to)) return;
    this.pending = NONE;
    if (this.at(to).takesKeys) this.isFront(to);
  }
  private isFront(win: Win): void {
    const before = this.front;
    [this.front, this.pending] = [win, NONE];
    if (before !== NONE) this.writesState(before);
    if (win === NONE) return;
    this.isUsed(win);
    this.turns(win, { calls: false });
    this.writesState(win);
  }
  loses(from: Win): void {
    if (from === this.front && from !== NONE) this.isFront(NONE);
  }
  protected override statesOf(win: Win): readonly string[] {
    return [...super.statesOf(win), ...(this.at(win).desk === EVERY_DESK ? ['STICKY'] : [])];
  }
  private focuses(win: Win, stamp: number, isAnyway = false): void {
    if (!this.visible.has(win)) {
      if (this.front !== NONE) this.isFront(NONE);
      this.pending = NONE;
      return this.gives(NONE, stamp);
    }
    this.calls(win, false);
    if ((win === this.front && !isAnyway) || !this.at(win).takesKeys) return;
    this.pending = win;
    this.gives(win, stamp);
  }
  /** The highest one, but none of a higher layer. Those of another desktop come last. */
  private highest(rank: number, but: Win = NONE): Win {
    const can = this.stack.filter(
      (win) => this.visible.has(win) && this.at(win).takesKeys && this.rank(win) <= rank && win !== but,
    );
    return can.findLast((win) => this.isHere(win)) ?? can.at(-1) ?? NONE;
  }
  /** Also if none is in front, wherever the one is that goes. */
  private passesOn(from: Win, but: Win = from): void {
    const current = this.front || this.pending;
    if (current === NONE || current === from) this.focuses(this.highest(this.rank(from), but), this.clock, true);
  }

  protected override raises(win: Win): void {
    if (win === this.raised || this.count < 2) return;
    super.raises(win);
    this.raised = win;
  }
  /** Of two windows none goes behind the other. */
  protected override isUsedFirst(win: Win): void {
    if (this.count > 2) super.isUsedFirst(win);
  }
  private comes(win: Win): void {
    if (this.visible.has(win)) return;
    this.turns(win, { isHidden: false });
    this.shows(win);
    this.writesKind(win, false);
    this.writesState(win);
  }
  protected opens(win: Win, app: number): void {
    this.takes(win, app);
    this.writesState(win);
    this.writesDesk(win);
    this.all = [win, ...this.all];
    this.order = [...this.order, win];
    const isWelcome = !this.isQuiet(win) && this.at(win).takesKeys;
    if (!isWelcome) this.isUsed(win);
    this.writesList();
    this.raises(win);
    if (!isWelcome && this.front !== NONE) this.isUsed(this.front);
    this.comes(win);
    if (isWelcome) this.focuses(win, this.clock);
    this.writesState(win);
  }
  closes(win: Win): void {
    this.passesOn(win);
    this.forgets(win);
  }
  override forgets(win: Win): void {
    this.left = without(this.left, win);
    if (win === this.raised) this.raised = NONE;
    if (win === this.pending) this.pending = NONE;
    super.forgets(win);
  }
  /** It brings it here. */
  wants(win: Win): void {
    this.activates(win, this.clock);
  }
  asks(win: Win, stamp: number): void {
    this.activates(win, stamp);
  }
  private activates(win: Win, stamp: number): void {
    if (!this.isHere(win)) this.sends(win, this.desk);
    this.comes(win);
    this.raises(win);
    this.focuses(win, stamp);
  }
  override lowers(win: Win): void {
    if (this.count < 2) return;
    super.lowers(win);
    this.goesDown(win);
  }
  /** Of two of the same layer, and only for the lower one. */
  override putsOver(win: Win, other: Win): void {
    if (win === this.raised || !this.windows.has(other)) return;
    const others = without(this.order, win);
    this.order = others.toSpliced(others.indexOf(other) + 1, 0, win);
    this.writesStack();
    this.raised = win;
  }
  override putsUnder(win: Win, other: Win): void {
    if (!this.windows.has(other)) return;
    const stack = without(this.stack, win);
    const next = stack[stack.indexOf(other) - 1];
    // Under all of its layer if one of a higher layer would be right under it.
    const isLowest = next !== undefined && this.rank(next) > this.rank(win);
    this.order = isLowest ? [win, ...stack] : stack.toSpliced(stack.indexOf(other), 0, win);
    this.writesStack();
    this.goesDown(win);
  }
  private goesDown(win: Win): void {
    this.passesOn(win, NONE);
    if (win === this.raised) this.raised = NONE;
  }
  /** It has to leave one before it can go to the other. */
  sets(win: Win, layer: 'over' | 'under', isOn: boolean): void {
    if (this.at(win).layer !== (isOn ? undefined : layer)) return;
    this.turns(win, { layer: isOn ? layer : undefined });
    if (win === this.raised) this.raised = NONE;
    this.raises(win);
    this.writesState(win);
  }
  marks(win: Win, calls: boolean): void {
    if (!calls || win !== (this.front || this.pending)) this.calls(win, calls);
  }
  private goesAway(win: Win, isHidden: boolean): void {
    this.passesOn(win);
    this.hides(win);
    if (isHidden) {
      this.turns(win, { isHidden });
      this.writesKind(win, true);
      this.isUsedFirst(win);
    }
    this.writesState(win);
  }
  minimises(win: Win): void {
    if (!this.at(win).isHidden) this.goesAway(win, true);
  }
  sends(win: Win, desk: number): void {
    if (this.at(win).desk === desk) return;
    if (this.at(win).desk === EVERY_DESK) {
      // First it stays on this one alone.
      this.isOn(win, this.desk);
      this.writesState(win);
      if (desk === this.desk) return;
    }
    this.isOn(win, desk);
    if (!this.isHere(win) && this.visible.has(win)) this.goesAway(win, false);
    if (this.isSeen(win) && !this.visible.has(win)) {
      this.shows(win);
      this.writesState(win);
    }
    if (desk === EVERY_DESK) this.writesState(win);
  }
  private isOn(win: Win, desk: number): void {
    this.turns(win, { desk });
    this.writesDesk(win);
  }
  goes(desk: number, stamp: number): void {
    if (desk === this.desk) return;
    const { front } = this;
    this.desk = desk;
    for (const win of this.stack.toReversed())
      if (this.at(win).desk === EVERY_DESK) this.writesDesk(win);
      else if (this.isSeen(win)) {
        this.shows(win);
        this.writesState(win);
      }
    for (const win of this.stack) {
      if (this.isHere(win)) continue;
      if (win === front) {
        this.left = [...this.left, win];
        this.focuses(NONE, stamp);
      }
      if (this.visible.has(win)) this.goesAway(win, false);
    }
    const last = this.stack.findLast((win) => {
      const { desk: its, takesKeys } = this.at(win);
      return its === EVERY_DESK ? win === front && takesKeys : its === desk && this.left.includes(win);
    });
    this.left = this.left.filter((win) => !this.isHere(win));
    this.writesShownDesk();
    // It does not look at those that are always over the others.
    if (last === undefined) return this.focuses(this.highest(LAYERS.indexOf(undefined)), stamp);
    const over = this.stack.slice(this.stack.indexOf(last) + 1);
    if (over.some((win) => this.isSeen(win) && this.rank(win) === this.rank(last))) this.raises(last);
    this.focuses(last, stamp);
  }
  protected clicks(win: Win, stamp: number): void {
    if (win === NONE) return;
    this.focuses(win, stamp);
    this.raises(win);
  }
  protected picks(win: Win): void {
    this.raises(win);
    this.comes(win);
    this.focuses(win, this.clock);
    this.raised = win;
  }
  protected override isListed(): boolean {
    return true;
  }
}

/** KWin's own word for ABOVE. It writes both. */
const STAYS = 'STAYS_ON_TOP';

/** Here a window comes back to its place when it leaves its layer. */
class KWin extends WindowManager {
  readonly name = 'KWin';
  /** What stands on each window, as far as it knows. It changes a part of that and leaves the rest. */
  private said: ReadonlyMap<Win, readonly string[]> = new Map();
  /** The same as `all` for each desktop alone, but not always in the same order. It says who is next. */
  private chains: ReadonlyMap<number, Wins> = new Map([0, 1].map((desk) => [desk, []]));
  /** The desktop that is shown, but it does not know that before the first change. */
  private current: number | undefined;
  /** It asked for the keyboard to go there, and did not hear yet that it came. It does not if it was there already. */
  private awaited: Wins = [];
  /** It was in front last. */
  private last: Win = NONE;

  private get recent(): Win {
    return this.awaited.at(-1) ?? this.front;
  }
  override reads(win: Win): void {
    this.said = new Map(this.said).set(win, this.server.states(win));
  }
  protected override writesState(win: Win, ...about: readonly State[]): void {
    if (!this.windows.has(win)) return;
    const its = this.statesOf(win).filter((state) => about.some((one) => one === state));
    const rest = (this.said.get(win) ?? []).filter((one) => !about.some((state) => state === one) && one !== STAYS);
    const states = STATES.filter((state) => its.includes(state) || rest.includes(state));
    const now = states.includes('ABOVE') ? [...states, STAYS] : states;
    this.said = new Map(this.said).set(win, now);
    this.writesStates(win, now);
  }
  /** It never does if that is the same app, or none. */
  private refuses(win: Win, before: Win): boolean {
    return before !== NONE && this.at(win).app !== this.at(before).app && this.saysNo();
  }
  hears(from: Win, to: Win): void {
    if (!this.isSeen(to)) {
      if (from !== NONE && from === this.front && !this.server.isComing) this.isFront(NONE);
      return;
    }
    const isWanted = this.awaited.includes(to);
    if (isWanted) this.awaited = this.awaited.slice(this.awaited.indexOf(to) + 1);
    if (isWanted || !this.refuses(to, this.last)) return this.isFront(to);
    // It can send it back.
    if (this.focuses(this.awaited.at(-1) ?? this.last)) this.marks(to, true);
    else this.isFront(to);
  }
  private isFront(win: Win): void {
    const before = this.front;
    if (win === before) return;
    this.front = win;
    if (before !== NONE) {
      if (this.at(before).isUrgent) this.calls(before, true);
      this.writesState(before, 'FOCUSED');
    }
    if (win === NONE) return;
    this.last = win;
    this.isUsed(win);
    this.turns(win, { calls: false });
    this.writesState(win, 'FOCUSED', 'DEMANDS_ATTENTION');
  }
  loses(): void {
    if (!this.server.isNowhere) return;
    if (this.recent === NONE) this.passesOn(NONE);
    else this.focuses(this.recent);
  }
  /** False if nothing can come of that. */
  private focuses(win: Win): boolean {
    if (win === NONE) {
      this.awaited = [];
      this.gives(NONE);
      return true;
    }
    if (!this.isSeen(win)) return false;
    // It does not look for another one if this one takes no keys.
    if (!this.at(win).takesKeys) this.calls(win, false);
    else {
      this.gives(win);
      this.awaited = [...this.awaited, win];
    }
    return true;
  }
  private passesOn(from: Win): void {
    if (from !== this.front && from !== this.awaited.at(-1)) return;
    if (from !== NONE) {
      if (from === this.front) this.isFront(NONE);
      this.awaited = without(this.awaited, from);
    }
    const chain = this.chains.get(this.desk) ?? [];
    this.focuses(chain.findLast((win) => this.isSeen(win) && win !== from) ?? NONE);
  }
  /** The one used last on this desktop. */
  private looksForFront(isBlocked = false): void {
    const chain = this.chains.get(this.desk) ?? [];
    const win = chain.findLast((one) => this.isSeen(one)) ?? NONE;
    if (win !== this.front) this.isFront(NONE);
    if (win === NONE || !isBlocked) this.focuses(win);
  }

  /** `there`: on a desktop that is not shown. */
  private changes(win: Win, change: (wins: Wins) => Wins, there = change): void {
    this.all = change(this.all);
    const { desk } = this.at(win);
    const chains = [...this.chains].map(([one, wins]) => {
      if (desk !== one && desk !== EVERY_DESK) return [one, without(wins, win)] as const;
      return [one, one === this.current ? change(wins) : there(wins)] as const;
    });
    this.chains = new Map(chains);
  }
  /** It leaves out one that takes no keys, but only when something else makes it look. */
  protected override isUsed(win: Win): void {
    const { takesKeys, desk } = this.at(win);
    if (!takesKeys) return this.changes(win, (wins) => without(wins, win));
    const isLast = (wins: Wins): Wins => [...without(wins, win), win];
    this.changes(win, isLast, desk === EVERY_DESK ? (wins) => this.has(wins, win) : isLast);
  }
  private has(wins: Wins, win: Win): Wins {
    if (wins.includes(win)) return wins;
    const isAfter = wins.length > 0 && wins.at(-1) === this.front;
    return isAfter ? wins.toSpliced(-1, 0, win) : [...wins, win];
  }
  private isNew(win: Win): void {
    if (!this.at(win).takesKeys) return;
    this.changes(win, (wins) => (wins.includes(win) ? wins : [...wins, win]));
  }
  /** Under all windows of the app in front, and used before all of those. */
  private goesUnderFront(win: Win): void {
    const others = without(this.order, win);
    this.order = [...others, win];
    const front = this.windows.get(this.front);
    if (!front || win === this.front || front.layer !== this.at(win).layer) return;
    const isLowest = (one: Win): boolean => this.at(one).app === front.app && this.at(one).layer === front.layer;
    this.goesUnder(win, this.at(win).app === front.app ? this.front : others.find(isLowest)!);
  }
  /** From now on it also counts as used before that one, or before all windows of the other app. */
  private goesUnder(win: Win, other: Win): void {
    const others = without(this.order, win);
    this.order = others.toSpliced(others.indexOf(other), 0, win);
    if (!this.at(win).takesKeys) return;
    const { app } = this.at(other);
    this.changes(win, (wins) => {
      if (!wins.includes(other)) return wins;
      const rest = without(wins, win);
      const at = this.at(win).app === app ? rest.indexOf(other) : rest.findIndex((one) => this.at(one).app === app);
      return rest.toSpliced(at, 0, win);
    });
  }
  override putsUnder(win: Win, other: Win): void {
    if (!this.windows.has(other)) return this.lowers(win);
    this.goesUnder(win, other);
    this.writesStack();
  }

  private comes(win: Win): void {
    this.writesState(win, 'HIDDEN');
    this.shows(win);
    this.writesKind(win, false);
  }
  private goesAway(win: Win): void {
    this.writesState(win, 'HIDDEN');
    this.hides(win);
    this.writesKind(win, true);
  }
  protected opens(win: Win, app: number): void {
    this.takes(win, app);
    this.reads(win);
    this.writesDesk(win);
    const isWelcome = !this.isQuiet(win) && !this.refuses(win, this.recent);
    if (!isWelcome) this.goesUnderFront(win);
    this.comes(win);
    if (!isWelcome) this.calls(win, true);
    else if (this.at(win).takesKeys) this.focuses(win);
    this.isNew(win);
    if (!this.order.includes(win)) this.order = [...this.order, win];
    this.writesList();
    this.writesStack();
  }
  closes(win: Win): void {
    this.passesOn(win);
    this.forgets(win);
  }
  override forgets(win: Win): void {
    this.awaited = without(this.awaited, win);
    if (win === this.last) this.last = NONE;
    this.chains = new Map([...this.chains].map(([desk, wins]) => [desk, without(wins, win)]));
    super.forgets(win);
  }
  wants(win: Win): void {
    const { takesKeys, desk } = this.at(win);
    if (!takesKeys) return;
    this.raises(win);
    if (!this.isHere(win)) this.showsDesk(desk, true);
    if (this.at(win).isHidden) {
      this.turns(win, { isHidden: false });
      this.comes(win);
    }
    this.focuses(win);
  }
  asks(win: Win): void {
    if (win === this.recent) return;
    if (this.refuses(win, this.recent)) this.marks(win, true);
    else this.wants(win);
  }
  marks(win: Win, calls: boolean): void {
    this.calls(win, calls && win !== this.front);
  }
  override accepts(win: Win): void {
    super.accepts(win);
    if (this.windows.get(win)?.isUrgent) this.marks(win, true);
  }
  sets(win: Win, layer: 'over' | 'under', isOn: boolean): void {
    const { layer: was } = this.at(win);
    const next = isOn ? layer : was === layer ? undefined : was;
    if (next === was) return;
    this.turns(win, { layer: next });
    this.writesState(win, 'ABOVE', 'BELOW');
    this.writesStack();
  }
  minimises(win: Win): void {
    if (this.at(win).isHidden || !this.at(win).takesKeys) return;
    this.turns(win, { isHidden: true });
    this.passesOn(win);
    this.goesAway(win);
  }
  /** Also to where it is, which puts it where a new one would come. */
  sends(win: Win, desk: number): void {
    if (this.at(win).desk !== desk) {
      this.turns(win, { desk });
      this.isUsed(win);
      this.writesDesk(win);
      this.looksAt(win);
    }
    if (this.isHere(win)) {
      this.goesUnderFront(win);
      return this.writesStack();
    }
    this.raises(win);
    if (win === this.front) this.looksForFront();
  }
  goes(desk: number): void {
    if (desk !== this.desk) this.showsDesk(desk);
  }
  private showsDesk(desk: number, isBlocked = false): void {
    [this.desk, this.current] = [desk, desk];
    for (const win of this.stack) if (!this.isHere(win)) this.looksAt(win);
    this.writesShownDesk();
    for (const win of this.stack.toReversed()) if (this.isHere(win)) this.looksAt(win);
    this.looksForFront(isBlocked);
  }
  /** It writes the state also if nothing changes. */
  private looksAt(win: Win): void {
    if (this.isSeen(win)) this.comes(win);
    else if (this.visible.has(win)) this.goesAway(win);
    else this.writesState(win, 'HIDDEN');
  }
  /** The one in front only comes up if another one did after it, also one of another layer. */
  protected clicks(win: Win): void {
    if (win === NONE) return;
    if (win === this.front && win === this.order.findLast((one) => this.isSeen(one))) return;
    this.focuses(win);
    this.raises(win);
  }
  protected picks(win: Win): void {
    this.wants(win);
  }
  protected override isListed(): boolean {
    return this.used.includes(this.front);
  }
  /** All keys go to it for a moment first. If they went nowhere before, it hears of that again, and then looks who is next. */
  override switches(times: number, stamp: number): void {
    if (!this.server.isNowhere) return this.walks(times, stamp);
    this.loses();
    this.rest = ['walks', times, stamp];
  }
}

export const MANAGERS = ['Openbox', 'Xfwm4', 'KWin'] as const;
export type Manager = (typeof MANAGERS)[number];
export const managerOf = (name: Manager, server: Server): WindowManager => new { Openbox, Xfwm4, KWin }[name](server);
