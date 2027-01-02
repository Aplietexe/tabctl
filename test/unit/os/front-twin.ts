// The screen of front-world.ts as it would be without agents. Whatever happens there is over at once.
//
// There can be more than one of these: the window that a person opens comes a little later where a helper looks at it first,
// and nobody can tell that from a browser that takes longer. So what happens meanwhile can come before it or after it.
import { NONE, type Win } from '../../../src/core/names.ts';
import { type Act, onImitation } from '../../harness/window-acts.ts';
import { BROWSER_APP, type Manager, managerOf, type WindowManager } from '../../harness/window-manager.ts';
import { Server } from '../../harness/x11-imitation.ts';

export function acts(on: WindowManager, [name, ...given]: Act): void {
  (onImitation(on)[name] as (...all: unknown[]) => void)(...given);
}
/** The same window manager when it is through with these. */
export function after(on: WindowManager, ...all: readonly Act[]): WindowManager {
  const next = on.copy();
  for (const act of all) {
    acts(next, act);
    while (next.isBusy) next.step();
  }
  return next;
}
/** As on the desktop of a person: with a panel, and with a window that is the desktop itself. */
export const managerOn = (server: Server, name: Manager): WindowManager =>
  Object.assign(managerOf(name, server), { others: 2 });
/**
 * If nobody has the keyboard, Alt+Tab of two of them starts from the window that was used first, also if that is on another
 * desktop or can't be chosen. There each window more makes a difference.
 */
export const canSwitch = ({ name, front }: WindowManager): boolean => name === 'Openbox' || front !== NONE;
/**
 * Is the one in front then still the one used last? A window manager can take another one for that, such as a window that
 * comes from another desktop. If it does so only for this desktop, nobody can bring that back after an agent.
 */
export function staysLast(on: WindowManager, act: Act): boolean {
  const next = after(on, act);
  const { front } = next;
  return after(next, ['goes', 1 - on.desk], ['goes', on.desk]).front === front;
}
/** Nor how windows of two desktops were used among each other. Does a new one get its place without those of the other one? */
function isPlacedHere(on: WindowManager, act: Act): boolean {
  const others = [...on.windows].flatMap(([win, { desk }]) => (desk === 1 - on.desk ? [win] : []));
  const alone = after(on, ...others.map((win) => ['closes', win] as const));
  return String(after(on, act).used) === String(after(alone, act).used);
}
export function canBeQuiet(on: WindowManager, app: number): boolean {
  const win = (Math.max(0, ...on.windows.keys()) + 1) as Win;
  const act = ['opens', win, app, true, true, false] as const;
  return staysLast(on, act) && isPlacedHere(on, act);
}
/** Nor where a window would stand without layers. */
export function canSet(on: WindowManager, win: Win, isOver: boolean): boolean {
  const seen = on.copy();
  seen.standsAsSeen();
  const act = ['sets', win, 'over', isOver] as const;
  return String(after(on, act).stack) === String(after(seen, act).stack);
}
export function canSend(on: WindowManager, win: Win, desk: number): boolean {
  if (desk === on.windows.get(win)?.desk || !staysLast(on, ['sends', win, desk])) return false;
  const seen = on.copy();
  seen.isUsedAsSeen();
  const acts = [
    ['sends', win, desk],
    ['goes', desk],
  ] as const;
  return String(after(on, ...acts).used) === String(after(seen, ...acts).used);
}
const isAbout = ([name, about]: Act): Win => (name === 'switches' || name === 'goes' ? NONE : (about as Win));

/**
 * Chrome goes by its window that came in use last. That can be another one than the one in which the person was last, such as
 * one where a page asked something. With agents either of the two is right.
 */
export class Twin {
  manager: WindowManager;
  /**
   * The windows of Chrome, the one that came in use last first, and none of the agents' in which the person never was. It is
   * in use until another window has the keyboard.
   */
  #inChrome: readonly Win[] = [];
  #inUse: ReadonlySet<Win> = new Set();
  /** The same windows, the one in which the person was last first. */
  #visited: readonly Win[] = [];
  /** Chrome keeps this one over a new one. */
  #pinned: Win = NONE;
  /** They have not come yet, and what their app wants of each. */
  #late: ReadonlyMap<Win, readonly Act[]> = new Map();
  /** The person wanted these over all others. */
  #over: ReadonlySet<Win> = new Set();
  /** Where Chrome can open the links that it is about to bring in front. */
  #links: readonly (readonly Win[])[] = [];
  /** They are there because of agents, and the person went for them. */
  #entered: ReadonlySet<Win> = new Set();

  constructor(name: Manager) {
    this.manager = managerOn(new Server(), name);
    this.#rests();
  }
  copy(): Twin {
    const its = Object.assign(new Twin(this.manager.name as Manager), { manager: this.manager.copy() });
    [its.#inChrome, its.#over, its.#late, its.#links] = [this.#inChrome, this.#over, this.#late, this.#links];
    [its.#entered, its.#inUse, its.#pinned, its.#visited] = [this.#entered, this.#inUse, this.#pinned, this.#visited];
    return its;
  }
  has(win: Win): boolean {
    return this.manager.windows.has(win);
  }
  /** Chrome takes this one for the last one that was used. */
  get last(): Win {
    return this.#inChrome.find((win) => this.has(win)) ?? NONE;
  }

  does(act: Act): void {
    const win = isAbout(act);
    const waiting = this.#late.get(win);
    if (!waiting) return this.#does(act);
    if (act[0] === 'asks') return this.isLate(win, [...waiting, act]);
    this.comes(win);
    this.#does(act);
  }
  #does(act: Act): void {
    const before = this.manager.front;
    acts(this.manager, act);
    const [name, win, app, isQuiet] = act;
    if (name === 'opens' && app === BROWSER_APP && !this.#entered.has(win))
      [this.#inChrome, this.#visited] = [this.#inChrome, this.#visited].map((wins) => [...wins, win]) as [Win[], Win[]];
    if (name === 'asks' || (name === 'opens' && !isQuiet)) this.#uses(win);
    this.#rests();
    const { front } = this.manager;
    if (name === 'clicks') this.#isSeen(win);
    if (front === before) return;
    this.#inUse = new Set([...this.#inUse].filter((one) => one !== before));
    this.#uses(front);
    if (this.#isChrome(front)) this.#visited = [front, ...this.#visited.filter((one) => one !== front)];
    this.#isSeen(front);
  }
  /** Nobody has to look there any more. */
  #isSeen(win: Win): void {
    if (this.manager.windows.get(win)?.isUrgent) this.does(['urges', win, false]);
  }
  /** And the browser says so while nobody has been there. The mark that the window manager made of that can stay or go. */
  finds(win: Win): readonly Twin[] {
    const other = this.manager.windows.get(win)?.calls ? this.copy() : undefined;
    this.#isSeen(win);
    if (!other) return [this];
    if (this.manager.windows.get(win)!.calls) this.does(['marks', win, false]);
    other.manager.overlooks(win);
    other.does(['urges', win, false]);
    return [this, other];
  }
  #isChrome(win: Win): boolean {
    return this.manager.windows.get(win)?.app === BROWSER_APP;
  }
  #uses(win: Win): void {
    if (!this.#isChrome(win) || this.#inUse.has(win)) return;
    this.#inUse = new Set([...this.#inUse, win]);
    this.#inChrome = [win, ...this.#inChrome.filter((one) => one !== win)];
  }
  /**
   * Once Chrome wanted a window in front in vain, it takes it for one in use, until that had the keyboard and lost it. Where an
   * agent worked it knows better.
   */
  isInUse(isIn: (win: Win) => boolean): void {
    this.#inUse = new Set([...this.#inUse].filter((win) => win === this.manager.front || isIn(win)));
  }
  /** In Chrome it came in use only now. If nobody can hear of that, it is fine too if that had no effect. */
  counts(win: Win, isHeard: boolean): readonly Twin[] {
    if (win !== this.manager.front || win === this.last) return [this];
    const others = isHeard ? [] : [this.copy()];
    this.#inUse = new Set([...this.#inUse].filter((one) => one !== win));
    this.#uses(win);
    return [this, ...others];
  }
  /** Chrome does so with its last window, if it still is in use, while it shows one that is not to be in front. */
  pins(isOn: boolean, hadAgents: boolean): readonly Twin[] {
    const those = new Set(isOn ? [this.last, ...(hadAgents ? [this.manager.front] : [])] : [this.#pinned]);
    const canBe = (win: Win): boolean => this.#inUse.has(win) && this.manager.windows.get(win)!.layer !== 'over';
    const pinned = isOn ? [...new Set([...those].map((win) => (canBe(win) ? win : NONE)))] : [...those];
    const all = pinned.map((_, i) => (i === 0 ? this : this.copy()));
    for (const [i, twin] of all.entries()) {
      twin.#pinned = pinned[i]!;
      if (twin.#pinned !== NONE) twin.does(['sets', twin.#pinned, 'over', isOn]);
    }
    return all;
  }
  /** All that came at once has to wait for this one. */
  isLate(win: Win, waiting: readonly Act[]): void {
    this.#late = new Map(this.#late).set(win, waiting);
  }
  comes(win: Win): void {
    const waiting = this.#late.get(win);
    if (!waiting) return;
    this.#late = new Map([...this.#late].filter(([one]) => one !== win));
    for (const act of waiting) this.#does(act);
  }
  get late(): readonly Win[] {
    return [...this.#late.keys()];
  }

  /** A helper starts. Where the person was before that only Chrome can say. */
  isWatched(): readonly Twin[] {
    if (String(this.#visited) === String(this.#inChrome)) return [this];
    const other = this.copy();
    other.#visited = other.#inChrome;
    return [this, other];
  }

  /**
   * Chrome opens a link in its window that was used last on this desktop, or else on any, but not in every window.
   * `isAnywhere`: it does not look at the desktop.
   */
  opensLink(takesLinks: (win: Win) => boolean, isAnywhere: boolean, hadAgents: boolean): void {
    const wins = [this.#inChrome, ...(hadAgents ? [this.#visited] : [])].flatMap((windows) => {
      const all = windows.filter((one) => this.has(one) && takesLinks(one));
      return all.find((one) => isAnywhere || this.manager.isHere(one)) ?? all[0] ?? [];
    });
    this.#links = [...this.#links, wins];
    if (wins[0] !== undefined) this.#uses(wins[0]);
  }
  /** `other`: Chrome may not have heard yet of the window in which the person was last, and opened it there. */
  asksForLink(other: Win | undefined): readonly Twin[] {
    const [wins = [], ...others] = this.#links;
    this.#links = others;
    const asks = [...new Set([...wins, other])].filter((one) => one !== undefined && this.has(one));
    if (asks.length === 0) return [this];
    const all = asks.map((_, i) => (i === 0 ? this : this.copy()));
    all.forEach((twin, i) => twin.does(['asks', asks[i]!]));
    return all;
  }
  /** The person goes to one that is there because of agents, or Chrome brings it. From now on it is one like all others. */
  enters(win: Win, real: WindowManager, by: 'wants' | 'asks'): void {
    const { desk, isHidden, isUrgent } = real.windows.get(win)!;
    this.#entered = new Set([...this.#entered, win]);
    this.does(['opens', win, BROWSER_APP, true, true, false]);
    this.manager.remembersAs(real, win);
    if (isHidden) this.does(['minimises', win]);
    if (desk !== this.manager.desk) this.does(['sends', win, desk]);
    if (this.#over.has(win)) this.does(['sets', win, 'over', true]);
    if (isUrgent) this.does(['urges', win, true]);
    this.does([by, win]);
  }
  /** Until it is out of their way again. Nobody closed it, so nothing comes of that. */
  leaves(win: Win): void {
    const others = [...this.#over].filter((one) => one !== win);
    this.#over = new Set(this.manager.windows.get(win)?.layer === 'over' ? [...others, win] : others);
    this.#inChrome = this.#inChrome.filter((one) => one !== win);
    this.#visited = this.#visited.filter((one) => one !== win);
    this.#inUse = new Set([...this.#inUse].filter((one) => one !== win));
    this.manager.forgets(win);
    this.does(['closes', win]);
  }
  /** If the windows were in another order for a moment, the person took the one that they saw. */
  switches(times: number, picked: Win): void {
    const isOther =
      picked !== after(this.manager, ['switches', times]).picked && (this.has(picked) || this.#late.has(picked));
    this.does(isOther ? ['wants', picked] : ['switches', times]);
  }
  #rests(): void {
    while (this.manager.isBusy) this.manager.step();
  }
}
