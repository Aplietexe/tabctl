import type { Page, Route } from 'playwright-core';
import { write } from '../../shared/answer.ts';
import { say } from '../../shared/facts.ts';
import type { Fact } from '../../shared/facts.ts';
import type { Became, ScriptLine } from '../../shared/facts/job.ts';
import type { JobId, TabId } from '../../shared/names.ts';
import { until } from '../relay/inside.ts';
import type { Script as Known } from '../seams.ts';
import { within } from '../within.ts';
import type { Code } from './code.ts';
import { ENDED } from './ended.ts';
import { Setups } from './setups.ts';
import { Timers } from './timers.ts';
import { turn } from './turns.ts';
import { asScript } from './whose.ts';

export interface Order extends Code {
  readonly at: string;
  readonly tab: TabId | undefined;
  readonly files: readonly string[];
}

export type End =
  | { readonly how: 'finished'; readonly gave: unknown }
  | { readonly how: 'failed'; readonly error: unknown }
  | { readonly how: 'frozen'; readonly at: ScriptLine | undefined; readonly forMs: number }
  | { readonly how: 'stopped'; readonly by: 'agent' | 'person' };

/** Thrown in a script at a point where only a fact can say what happened. It ends the script unless that catches it. */
export class Told extends Error {
  readonly facts: readonly Fact[];
  constructor(facts: readonly Fact[]) {
    const words = write(facts.flatMap(say), (text) => text);
    super(words.map((part) => ('line' in part ? part.line : part.text)).join(' '));
    this.facts = facts;
  }
}

export interface Started {
  readonly call: string;
  readonly asked: Error;
  readonly tab?: TabId | undefined;
  became(): Became;
}

export interface Aside {
  readonly error: unknown;
  readonly event: string | undefined;
}
const MOST_ASIDES = 50;

export class Script implements Known {
  readonly order: Order;
  /** What it gave to be typed. Its line in an error is without that. */
  readonly typed = new Set<string>();
  readonly began = Date.now();
  readonly tabs = new Set<TabId>();
  readonly secretTabs = new Set<TabId>();
  readonly disconnected = new Set<TabId>();
  readonly setups = new Setups();
  blank: Page | undefined;
  readonly #used = new Set<Page>();
  ran = false;
  ownTimeout = false;
  timeout: number | undefined;
  readonly timers = new Timers((run) => {
    this.turn(run).catch((error: unknown) => this.failedAside(error, error));
  });
  readonly #told: (() => Fact | undefined)[] = [];
  readonly unfinished = new Set<Promise<unknown>>();
  readonly #asides = new Map<unknown, Aside>();
  readonly #watch: () => void;
  readonly #held = new Set<Route>();
  readonly #stop = new AbortController();
  readonly #done = new AbortController();
  readonly #going = new Map<Promise<unknown>, Started>();
  readonly #ended = Promise.withResolvers<End>();
  /** Whoever comes first says how it ended. */
  readonly ended = this.#ended.promise;

  constructor(order: Order, watch: () => void) {
    this.order = { ...order, typed: this.typed };
    this.#watch = watch;
  }

  get job(): JobId {
    return this.order.job;
  }
  /** From here on nothing of it goes on, and what it listens to records nothing more. */
  get stopped(): AbortSignal {
    return this.#stop.signal;
  }
  get done(): AbortSignal {
    return this.#done.signal;
  }

  uses(page: Page): void {
    this.#used.delete(page);
    this.#used.add(page);
  }
  lastUsed(pages: readonly Page[]): readonly Page[] {
    const used = [...this.#used].toReversed().filter((page) => pages.includes(page));
    return [...used, ...pages.filter((page) => !this.#used.has(page)).toReversed()];
  }

  tell(fact: Fact): void {
    this.tellLater(() => fact);
  }
  /** Asked for when the answer is made. By then it can have become untrue. */
  tellLater(fact: () => Fact | undefined): void {
    this.#told.push(fact);
  }
  get facts(): readonly Fact[] {
    return this.#told.flatMap((fact) => fact() ?? []);
  }

  async allFinished(): Promise<void> {
    for (let known = -1; known !== this.unfinished.size;) {
      known = this.unfinished.size;
      await Promise.allSettled(this.unfinished);
    }
  }

  enter<T>(run: () => T): T {
    return asScript(this, () => until(this.stopped, run));
  }

  /** The same in a turn of its own, in which it can be cut off if it never pauses. */
  turn<T>(run: () => T | Promise<T>): Promise<T> {
    return new Promise((done, failed) => {
      this.#begin(() => {
        if (this.stopped.aborted) return failed(this.stopped.reason);
        try {
          done(run());
        } catch (error) {
          failed(error);
        }
      });
    });
  }

  goesOn<T>(made: Promise<T>, started?: Started): Promise<T> {
    if (started && !this.over) this.#going.set(made, started);
    return new Promise((done, failed) => {
      made.then(
        (value) => {
          this.#going.delete(made);
          this.#begin(() => done(value));
        },
        (error: unknown) => {
          if (!this.isOfEnd(error)) this.#going.delete(made);
          this.#begin(() => failed(error));
        },
      );
    });
  }

  get leftUnderWay(): readonly Started[] {
    return [...this.#going.values()];
  }
  /** Until nothing of it goes on any more, but not for ever: some of it cannot be called off. */
  async ceased(ms: number): Promise<void> {
    await within(ms, Promise.allSettled(this.#going.keys()));
  }
  isOfEnd(error: unknown): boolean {
    const { reason } = this.done as { reason: unknown };
    return this.over && (error === reason || (error instanceof Error && error.cause === reason));
  }

  /** As this script, also what only fails a promise: if nobody waits for that, the error is one of the script. */
  #begin(run: () => void): void {
    turn(() => {
      this.#watch();
      this.enter(run);
    });
  }

  failedAside(about: unknown, error: unknown, event?: string): void {
    if (this.stopped.aborted || this.isOfEnd(error) || this.#asides.size >= MOST_ASIDES) return;
    this.#asides.set(about, { error, event });
  }
  tookCareOf(about: unknown): void {
    this.#asides.delete(about);
  }
  get asides(): readonly Aside[] {
    return [...this.#asides.values()];
  }

  holds(route: Route): void {
    this.#held.add(route);
  }

  get over(): boolean {
    return this.done.aborted;
  }
  mustRun(): void {
    if (this.over) throw new Error(ENDED);
  }

  end(end: End): void {
    this.timers.end();
    this.#ended.resolve(end);
    this.#done.abort(new Error(ENDED));
  }

  cutOff(): void {
    if (!this.stopped.aborted) this.#stop.abort(new Error('The script was stopped.'));
  }

  /** Everything it set up is as before, and requests that it held go on. */
  async takeBack(): Promise<void> {
    await this.setups.takeBack();
    // Most of them are done with, and Playwright says so.
    await Promise.all([...this.#held].map((route) => route.fallback().catch(() => {})));
    this.#held.clear();
  }
}
