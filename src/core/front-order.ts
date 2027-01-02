// How the screen would be without agents. What gets the keyboard is also raised by the window manager, shown if it was hidden,
// brought from another desktop and marked. If that was for an agent, or to undo that, all of it is put back. The rest is right
// as it is: people and other apps change things too.
import type { FrontOrder, Look, Windows } from './front.ts';
import type { Manner } from './front-manner.ts';
import type { Win } from './names.ts';

/** No window comes over one of the next layer. */
const LAYERS: readonly Look['layer'][] = ['under', undefined, 'over'];
/** So often in a row. Then the window manager has its reasons, and is right. */
const TRIES = 3;

export class Order {
  readonly #manner: Manner;
  /** As it was when nothing was on its way, and as the person changed it since: the lowest first, and what each looked like. */
  #stack: readonly Win[] = [];
  #looks: ReadonlyMap<Win, Look> = new Map();
  #desk: number | undefined;
  /** The window manager may have changed these because of an agent, or of us. */
  readonly #touched = new Set<Win>();
  /** The person went there, and the window manager may not have brought it up yet. */
  readonly #rising = new Set<Win>();
  #attempts = 0;

  constructor(screen: Windows, manner: Manner) {
    this.#manner = manner;
    this.#isRight(screen, () => false);
  }

  /** The desktop on which the person is. */
  get desk(): number | undefined {
    return this.#desk;
  }
  goes(desk: number | undefined): void {
    this.#desk = desk;
  }
  /** The one on which this window is for them, wherever it is now. */
  deskOf({ win, desk }: Look): number | undefined {
    const was = this.#touched.has(win) ? this.#looks.get(win) : undefined;
    return was ? was.desk : desk;
  }
  /** The highest. */
  last(isFine: (win: Win) => boolean): Win | undefined {
    return this.#stack.findLast(isFine);
  }
  touches(win: Win): void {
    this.#touched.add(win);
  }
  /** It is about to, whatever was done about the last time. */
  isAsked(win: Win): void {
    this.touches(win);
    this.#attempts = 0;
  }
  isTouched(win: Win): boolean {
    return this.#touched.has(win);
  }
  /** Nothing changed, or that was for the person. */
  isFine(win: Win): void {
    this.#touched.delete(win);
  }
  /** The person went there, and it comes up for them. `look`: if all of that is known already. */
  comes(win: Win, look?: Look): void {
    this.#forgets(win);
    this.#rising.add(win);
    this.#stack = [...this.#stack, win];
    this.#looks = new Map([...this.#looks].filter(([one]) => one !== win));
    if (look) this.#looks = new Map(this.#looks).set(win, look);
  }

  /**
   * It came a while ago, and these have come in front since. `isQuiet`: it did not want the keyboard. `under`: this one was
   * over all others until it was there. `front`: the one in front, if that is among them.
   */
  isNew(look: Look, isQuiet: boolean, later: readonly Win[], under: Win | undefined, front: Win | undefined): void {
    const { win } = look;
    this.comes(win, look);
    if (under !== undefined && !this.#manner.isByApp) {
      const others = this.#stack.filter((one) => one !== under);
      const at = this.#manner.isUnderFront && front !== undefined ? others.indexOf(front) : -1;
      this.#stack = others.toSpliced(at < 0 ? others.length : at, 0, under);
      this.#touched.add(under);
    }
    for (const one of later) this.comes(one);
    // It is put where it would be, and only then anybody knows where that is.
    if (isQuiet && this.#manner.isByApp && under === undefined) return this.#forgets(win);
    this.#touched.add(win);
  }
  /** If nobody touched it, the person did that, or an app. On another desktop it has another place too. */
  changes(look: Look, was: Look): void {
    const { win, desk } = look;
    if (this.#touched.has(win)) return;
    this.#looks = new Map(this.#looks).set(win, look);
    if (desk !== was.desk) this.#forgets(win);
  }
  /** Whatever it looks like now. */
  isHidden(win: Win): void {
    const look = this.#looks.get(win);
    if (look) this.#looks = new Map(this.#looks).set(win, { ...look, isHidden: true });
  }
  /** What nobody touched has the right place. `isMoving`: that one may not have its place yet. */
  sees(screen: Windows, isAway: (win: Win) => boolean, isMoving: (win: Win) => boolean): void {
    const stack = stackOf(screen, (win) => isAway(win) || (isMoving(win) && !this.#stack.includes(win)));
    // A new one belongs over all that it came over.
    for (const [i, win] of stack.entries()) {
      if (this.#stack.includes(win)) continue;
      const at = Math.max(-1, ...stack.slice(0, i).map((one) => this.#stack.indexOf(one))) + 1;
      this.#stack = this.#stack.toSpliced(at, 0, win);
    }
    this.#stack = this.#among(stack, (win) => this.#touched.has(win) || this.#rising.has(win) || isMoving(win));
  }
  #forgets(win: Win): void {
    this.#touched.delete(win);
    this.#rising.delete(win);
    this.#stack = this.#stack.filter((one) => one !== win);
  }

  /** Nothing is on its way. If nobody touched anything, all is right as it is. */
  rests(screen: Windows, isAway: (win: Win) => boolean): void {
    if (this.#touched.size === 0) this.#isRight(screen, isAway);
  }
  /** What has to be done then, one after the other. */
  tidies(screen: Windows, front: Win, isAway: (win: Win) => boolean): readonly FrontOrder[] {
    const isTouched = this.#touched.size > 0 && this.#attempts++ < TRIES;
    const puts = isTouched ? this.#puts(screen, front) : [];
    // What is hidden or sent away now has no place among the others.
    const orders = isTouched && puts.length === 0 ? this.#moves(screen, front, isAway) : puts;
    if (orders.length === 0) this.#isRight(screen, isAway);
    for (const order of orders) if ('win' in order) this.#touched.add(order.win);
    return orders;
  }
  #isRight(screen: Windows, isAway: (win: Win) => boolean): void {
    this.#stack = stackOf(screen, isAway);
    this.#looks = new Map(screen.all.map((look) => [look.win, look]));
    this.#desk = screen.desk;
    this.#touched.clear();
    this.#rising.clear();
    this.#attempts = 0;
  }

  /** All but its place. */
  #puts({ all }: Windows, front: Win): readonly FrontOrder[] {
    const touched = all.filter(({ win }) => this.#touched.has(win) && win !== front);
    return touched.flatMap(({ win, desk, isHidden, calls }): FrontOrder[] => {
      const was = this.#looks.get(win);
      return [
        ...(was && was.desk !== desk ? [{ do: 'send', win, desk: was.desk } as const] : []),
        ...(was?.isHidden && !isHidden ? [{ do: 'hide', win } as const] : []),
        ...(was && was.calls !== calls ? [{ do: was.calls ? 'call' : 'calm', win } as const] : []),
      ];
    });
  }

  /**
   * Some next to each other stay where they are, and the others go under or over these, one after the other. With as few
   * orders as that takes, because the person sees each of them.
   */
  #moves(screen: Windows, front: Win, isAway: (win: Win) => boolean): readonly FrontOrder[] {
    const { isExact, isByApp } = this.#manner;
    return LAYERS.flatMap((layer) => {
      const looks = screen.all.filter((one) => one.layer === layer);
      const now = stackOf({ ...screen, all: looks }, isAway);
      const wanted = this.#among(now, (win) => this.#touched.has(win));
      const isSorted = (win: Win, i: number, wins: readonly Win[]): boolean =>
        i === 0 || now.indexOf(wins[i - 1]!) < now.indexOf(win);
      const plans = wanted.flatMap((_, less) =>
        wanted.slice(0, wanted.length - less).flatMap((_win, first, { length }) => {
          const those = wanted.slice(first, length);
          // One takes a window that goes over another for used after it, and one takes the keyboard from one that goes under.
          const canBe = isByApp ? less === 0 : !isExact || !wanted.includes(front) || those.includes(front);
          return canBe && those.every(isSorted) ? [this.#plan(now, wanted, first, length)] : [];
        }),
      );
      // What is hidden or on another desktop can move as it likes.
      const seen = looks.filter(({ desk, isHidden }) => !isHidden && [undefined, screen.desk].includes(desk));
      const shows = (plan: readonly FrontOrder[]): number =>
        plan.filter((order) => seen.some((look) => 'win' in order && look.win === order.win)).length;
      return plans.toSorted((a, b) => shows(a) - shows(b) || a.length - b.length)[0] ?? [];
    });
  }
  /** Those from `first` on stay, up to the one before `next`. */
  #plan(now: readonly Win[], wanted: readonly Win[], first: number, next: number): readonly FrontOrder[] {
    const { isExact } = this.#manner;
    const orders: FrontOrder[] = [];
    let wins = now;
    const goes = (win: Win, at: number): void => void (wins = wins.filter((one) => one !== win).toSpliced(at, 0, win));
    for (const win of wanted.slice(0, first).toReversed()) {
      const over = wanted[wanted.indexOf(win) + 1]!;
      if (wins.indexOf(win) < wins.indexOf(over)) continue;
      // Under all, if it cannot do better. Then those that belong under it have to follow.
      goes(win, isExact ? wins.indexOf(over) : 0);
      orders.push({ do: 'lower', win, under: isExact ? over : undefined });
    }
    // The one that came up last is not raised again when the person goes there, so it has to be the highest.
    for (const win of wanted.slice(next)) {
      if (wins.indexOf(win) > wins.indexOf(wanted[wanted.indexOf(win) - 1]!)) continue;
      orders.push({ do: 'raise', win, over: wins.at(-1)! });
      goes(win, wins.length);
    }
    return orders;
  }
  /**
   * These with each loose one under those that were over it. Also those of another desktop, though nobody sees them
   * together: where a window comes later can depend on that.
   */
  #among(stack: readonly Win[], isLoose: (win: Win) => boolean): readonly Win[] {
    const before = this.#stack;
    const loose = before.filter((win) => stack.includes(win) && isLoose(win));
    const rest = stack.filter((win) => !loose.includes(win));
    return loose.reduceRight<readonly Win[]>((wins, win) => {
      const under = before.slice(0, before.indexOf(win));
      const over = wins.findIndex((other) => !under.includes(other));
      return wins.toSpliced(over < 0 ? wins.length : over, 0, win);
    }, rest);
  }
}

/** Also those that are hidden: window managers go by their places too. */
const stackOf = ({ all }: Windows, isAway: (win: Win) => boolean): readonly Win[] =>
  all.map(({ win }) => win).filter((win) => !isAway(win));
