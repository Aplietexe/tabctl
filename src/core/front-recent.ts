// In which order the windows of Chrome were used. Chrome opens the links of other apps in the last one, shows only there what
// a page asks, and lifts it over all others for a moment when it shows a new one that is not to be in front.
//
// A window is in use from when it gets the keyboard, or when Chrome itself brings it up, until it loses the keyboard. Only one
// that was not in use before becomes the last one. Chrome says so each time, a little later. Until then this goes by what
// happened, and from then on by what Chrome said.
import type { Win } from './names.ts';

/** Less than between any two things that happened. */
const NEXT = 2 ** -20;

export class Recent {
  /** When each was used last. What was before anybody looked counts from 0 to 1, and new ones count back from 0. */
  readonly #at = new Map<Win, number>();
  /** The same without what Chrome has not said yet. */
  readonly #before = new Map<Win, number>();
  readonly #inUse = new Set<Win>();
  /** Nobody can tell of these. */
  readonly #unclear = new Set<Win>();
  /** Chrome says it of this one. Nobody hears it of some others, so if one of those can have become the last one, it has. */
  readonly #names: (win: Win) => boolean;
  #now = 1;
  #new = 0;

  constructor(names: (win: Win) => boolean = () => true) {
    this.#names = names;
  }

  /** The last one first, and at the end those that were never used, in the order in which they came. */
  get all(): readonly Win[] {
    return [...this.#at].toSorted(([, one], [, other]) => other - one).map(([win]) => win);
  }
  get last(): Win | undefined {
    return this.all[0];
  }
  /** All that can be. */
  get inUse(): readonly Win[] {
    return [...this.#inUse, ...this.#unclear];
  }
  /** Something happened of which Chrome has not said yet whether it counts. */
  get isOpen(): boolean {
    return this.#before.size > 0;
  }

  /** Before anybody looked. The higher `at` is, the later. 0: nobody knows when. */
  wasUsed(win: Win, at: number): void {
    const its = at / (1 + at);
    if (!this.#at.has(win)) this.#at.set(win, its);
    else if (this.#before.get(win) === 0) this.#before.set(win, its);
  }
  opens(win: Win): void {
    this.#at.set(win, --this.#new);
  }
  isLast(win: Win): void {
    this.#at.set(win, ++this.#now);
  }
  uses(win: Win): void {
    // If it was in use already, this does not count, and Chrome will not name it.
    if (!this.#inUse.has(win)) {
      if (!this.#before.has(win)) this.#before.set(win, this.#at.get(win) ?? 0);
      this.isLast(win);
    }
    this.#inUse.add(win);
    this.#unclear.delete(win);
  }
  canBeInUse(win: Win): void {
    if (!this.#inUse.has(win)) this.#unclear.add(win);
  }
  leaves(win: Win): void {
    this.#inUse.delete(win);
    this.#unclear.delete(win);
  }
  closes(win: Win): void {
    this.leaves(win);
    this.#at.delete(win);
    this.#before.delete(win);
  }

  /** To be given to `isSaid` when Chrome has said all that it says of what happened until now. */
  asks(): number {
    return ++this.#now;
  }
  /**
   * Since the last time it named these, the last one last. Of others that were used nobody can tell whether that was before
   * or after these, and most likely it does not count. `last`: this one was named after all others, whatever those are.
   */
  isSaid(until: number, named: readonly Win[], last: Win | undefined): void {
    // It names them in the order in which each became the last one. So these come after all that it named before.
    const isBefore = ([win, its]: [Win, number]): boolean => (this.#names(win) ? !this.#before.has(win) : its <= until);
    let at = Math.max(0, ...[...this.#at].filter(isBefore).map(([, its]) => its));
    for (const win of named) {
      const isKnown = this.#before.delete(win);
      // Something in its page can have been the reason, and nobody hears of that.
      if (!isKnown) this.canBeInUse(win);
      at = Math.max(at + NEXT, isKnown ? this.#at.get(win)! : until);
      this.#at.set(win, at);
    }
    for (const [win, before] of this.#before) {
      if (this.#at.get(win)! > until) continue;
      // Else it would have named it.
      if (this.#names(win)) this.#at.set(win, before);
      this.#before.delete(win);
    }
    const latest = this.all.find((win) => !this.#before.has(win));
    if (last === undefined || latest === undefined || latest === last || this.#before.has(last)) return;
    this.#at.set(last, this.#at.get(latest)! + NEXT);
  }
}
