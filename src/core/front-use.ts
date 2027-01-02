// In which order the windows were used. A window manager remembers that, for Alt+Tab and for which one is next. It takes each
// window that got the keyboard for one that was used after all others, also if an agent or we were the reason. So this keeps
// both orders, and says how the window manager gets the right one.
import type { Look } from './front.ts';
import type { Manner } from './front-manner.ts';
import { NONE, type Win } from './names.ts';

type Wins = readonly Win[];
interface Scene {
  /** The desktop that is shown. */
  readonly desk: number | undefined;
  /** It has the keyboard. */
  readonly front: Win;
}
/** As in `FrontOrder`. */
type UseOrder =
  | { readonly do: 'use'; readonly win: Win }
  | { readonly do: 'before'; readonly win: Win; readonly next: Win };
/** What it has to know of the windows. */
export interface Around {
  /** As the window manager has it. */
  readonly now: () => Scene;
  /** The desktop on which the person is. */
  readonly desk: () => number | undefined;
  readonly look: (win: Win) => Look | undefined;
  /** Nobody knows yet whether the person went there. */
  readonly isNew: (win: Win) => boolean;
  /** It is no window for the person. */
  readonly isAway: (win: Win) => boolean;
}

/** So many are remembered. */
const MANY = 40;
const without = (wins: Wins, win: Win): Wins => wins.filter((one) => one !== win);

export class Use {
  readonly #manner: Manner;
  readonly #around: Around;
  /** As the person used them, the latest last. NONE: they were in no window. */
  #person: Wins;
  /** As the window manager has it. Nobody is no window there. */
  #manager: Wins;
  /** They count as used at that time, and the person was not there. */
  readonly #apart = new Set<Win>();

  constructor(wins: Wins, manner: Manner, around: Around) {
    [this.#manner, this.#around] = [manner, around];
    this.#person = wins.slice(-MANY);
    this.#manager = without(this.#person, NONE);
  }

  /** Where the person is. NONE: in no window. */
  get home(): Win {
    return this.#homeOf(this.#person);
  }
  #homeOf(wins: Wins): Win {
    return wins.findLast((win) => !this.#around.isNew(win) && !this.#apart.has(win)) ?? NONE;
  }
  last(isFine: (win: Win) => boolean): Win | undefined {
    return this.#person.findLast(isFine);
  }
  since(win: Win): Wins {
    return this.#person.slice(this.#person.indexOf(win) + 1);
  }
  has(win: Win): boolean {
    return this.#person.includes(win);
  }

  // ---- what happens

  /** The person went there. `isBefore`: before the new ones on this desktop that wait for their place. */
  goes(win: Win, isBefore = false): void {
    // For a window manager nothing happens then.
    if (win === this.home && !(win === NONE && isBefore)) return;
    const { isNew, look, desk } = this.#around;
    const others = without(this.#person, win);
    const waits = (one: Win): boolean => isNew(one) && !look(one)?.isHidden && !this.#isElsewhere(one, desk());
    const at = isBefore ? others.findLastIndex((one) => !waits(one)) + 1 : others.length;
    this.#person = others.toSpliced(at, 0, win).slice(-MANY);
    this.#apart.delete(win);
  }
  /** The window manager takes it for the one used last. */
  gets(win: Win): void {
    if (win !== NONE) this.#manager = [...without(this.#manager, win), win].slice(-MANY);
  }
  /** It is the one used last where nobody looks, and that is right. */
  isUsedThere(win: Win): void {
    this.gets(win);
    this.#person = [...without(this.#person, win), win].slice(-MANY);
    this.#apart.add(win);
  }
  /** The window manager has a new one, and it does not have the keyboard. `lifted`: that one was over all others then. */
  comes(win: Win, lifted?: Win): void {
    // One leaves out those that are held back.
    if (this.#manner.isByApp && this.#around.isNew(win)) return;
    const others = without(this.#manager, win);
    this.#manager = others.toSpliced(this.#placeOfNew(win, others, this.#around.now(), lifted), 0, win);
  }
  /** One changed its desktop, and the person did not go there. It counts as used last, or as before the one in front. */
  isSent(win: Win): void {
    const { look, now } = this.#around;
    const { front, desk } = now();
    if (!this.#manner.isByApp || front === win) return;
    const isBeside = front !== NONE && look(win)?.layer === look(front)?.layer;
    if (this.#isElsewhere(win, desk) || !isBeside) return this.isUsedThere(win);
    this.comes(win);
    this.#person = without(this.#person, win);
    this.isQuiet(win);
  }
  /** And it did not want it. So it has the place that it would have got without agents when it came. */
  isQuiet(win: Win, lifted?: Win): void {
    const at = this.#person.includes(win) ? this.#person.indexOf(win) : this.#person.length;
    const before = this.#person.slice(0, at);
    const others = without(before, NONE);
    const scene = { desk: this.#around.desk(), front: this.#homeOf(before) };
    const next = others[this.#placeOfNew(win, others, scene, lifted)];
    this.#person = [
      ...before.toSpliced(next === undefined ? at : before.indexOf(next), 0, win),
      ...this.#person.slice(at + 1),
    ];
    this.#apart.add(win);
  }
  /** It is out of the person's way. */
  forgets(win: Win): void {
    [this.#person, this.#manager] = [without(this.#person, win), without(this.#manager, win)];
    this.#apart.delete(win);
  }
  /** It was closed. If the person was there, that stays known. */
  isGone(win: Win): void {
    this.#manager = without(this.#manager, win);
  }

  #placeOfNew(win: Win, others: Wins, { desk, front }: Scene, lifted: Win | undefined): number {
    const { look } = this.#around;
    // One goes by its list, in which those that are hidden come after all others, and the others by what is in front.
    if (this.#manner.isCallUse) {
      const last = others.findLastIndex((one) => !look(one)?.isHidden);
      return last < 0 ? others.length : last;
    }
    if (!others.includes(front)) return others.length;
    if (!this.#manner.isByApp) return others.indexOf(front);
    const isBeside = !this.#isElsewhere(win, desk) && look(win)?.layer === look(front)?.layer;
    return lifted === front || !isBeside ? others.length : this.#placeBefore(win, front, others);
  }
  #isElsewhere(win: Win, desk: number | undefined): boolean {
    const its = this.#around.look(win)?.desk;
    return its !== undefined && its !== desk;
  }
  /** A window manager that goes by apps puts one right before another of the same app, or before all of another app. */
  #placeBefore(win: Win, next: Win, others: Wins): number {
    const { look } = this.#around;
    const app = look(next)?.app;
    if (look(win)?.app === app) return others.indexOf(next);
    return others.findIndex((one) => look(one)?.app === app);
  }

  // ---- what has to be done

  /**
   * So that the window manager has them in the right order. For moments when nothing is on its way. What counts is the order
   * on each desktop alone. Some repairs have to wait until theirs is shown.
   */
  tidies(): readonly UseOrder[] {
    const { isByApp, isCallUse } = this.#manner;
    const shown = this.#around.now().desk;
    const elsewhere = isByApp || isCallUse ? this.#desks : [];
    return [...new Set([shown, ...elsewhere])].flatMap((desk) => {
      const isIn = this.#isOn(desk);
      if (isByApp) return this.#puts(this.#person.filter(isIn));
      if (this.#isRight(desk)) return [];
      // Whoever is used last gets the keyboard. So that is where the person is, whatever counted as used later.
      const { home } = this;
      if (desk === shown && isIn(home)) this.#person = [...without(this.#person, home), home];
      return this.#usesAgain(this.#person.filter(isIn), this.#manager.filter(isIn), desk === shown);
    });
  }
  /** There is something that has to wait. */
  get isOwed(): boolean {
    return !this.#desks.every((desk) => this.#isRight(desk));
  }
  #isRight(desk: number | undefined): boolean {
    const isIn = this.#isOn(desk);
    return String(this.#person.filter(isIn)) === String(this.#manager.filter(isIn));
  }
  get #desks(): readonly number[] {
    return [...new Set(this.#manager.flatMap((win) => this.#around.look(win)?.desk ?? []))];
  }
  /** Among these the order counts. */
  #isOn(desk: number | undefined): (win: Win) => boolean {
    const { look, isAway } = this.#around;
    return (win) => {
      const its = look(win);
      const isOne = its !== undefined && (its.desk ?? desk) === desk;
      return isOne && (this.#manner.isByApp || !its.isHidden) && !isAway(win);
    };
  }
  /** From the last on, each is put before the next one if it is not there. */
  #puts(wins: Wins): readonly UseOrder[] {
    const pairs = wins.slice(1).map((next, i) => [wins[i]!, next] as const);
    return pairs.toReversed().flatMap(([win, next]): UseOrder[] => {
      if (this.#manager.indexOf(win) < this.#manager.indexOf(next)) return [];
      const others = without(this.#manager, win);
      this.#manager = others.toSpliced(this.#placeBefore(win, next, others), 0, win);
      return [{ do: 'before', win, next }];
    });
  }
  /** All from the first one on that has the wrong place. */
  #usesAgain(wins: Wins, now: Wins, isShown: boolean): readonly UseOrder[] {
    const isRight = (_: Win, i: number): boolean => {
      const some = wins.slice(0, i + 1);
      return String(now.filter((win) => some.includes(win))) === String(some);
    };
    const later = wins.slice(wins.findLastIndex(isRight) + 1);
    if (later.length === 0) return [];
    for (const win of later) this.gets(win);
    // Then the keys go back to where the person is.
    const ends = isShown && !later.includes(this.home) ? [this.home] : [];
    return [...later, ...ends].map((win) => ({ do: 'use', win }));
  }
}
