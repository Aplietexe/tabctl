// The words the sets are written in.
import { LIMIT, SLOWER } from '../../harness/patience.ts';
import type { Agent, Ask, Said } from './agent.ts';
import type { Kind } from './browser.ts';
import type { Bench } from './bench.ts';
import type { Pages, Routes } from './site/server.ts';

export interface SetOptions {
  readonly only?: Kind;
  /** Runs only when named: it needs something that is not in our hands, or takes long. */
  readonly asked?: string;
  /** The program's clock can be moved. */
  readonly clock?: boolean;
  /** Nothing else runs meanwhile: it measures moments, and a busy computer makes them longer. */
  readonly quiet?: boolean;
  /** How many of its checks run at the same time. */
  readonly atOnce?: number;
  /** More for the browser's command line. */
  readonly browserArgs?: readonly string[];
  /** What the person has set in the browser, as its file has it. */
  readonly preferences?: object;
}

export interface TestSet {
  readonly name: string;
  readonly options: SetOptions;
  readonly pages: Pages;
  readonly routes: Routes;
  readonly checks: readonly Check[];
}

export interface Check {
  readonly name: string;
  readonly only?: Kind;
  /** Runs by itself, after the ones that may overlap. */
  readonly alone: boolean;
  /** In milliseconds. */
  readonly within: number;
  readonly run: (t: Test) => Promise<void>;
}

export const checksFor = (set: TestSet, kind: Kind, only?: string): Check[] =>
  set.checks.filter((c) => (!c.only || c.only === kind) && (!only || c.name.includes(only)));

/** What one check gets. */
export interface Test {
  readonly bench: Bench;
  readonly site: Bench['site'];
  readonly witness: Bench['witness'];
  readonly vault: Bench['vault'];
  readonly kind: Kind;
  /** Its own word: every address of this check carries it, and the record can be asked by it. */
  readonly k: string;
  /** The address of a page for this check. */
  page(path: string, more?: Record<string, string | number>): string;
  /** The same page, for the browser on another site. */
  otherSite(path: string, more?: Record<string, string | number>): string;
  /** The answer to a script. */
  run(code: string, more?: Omit<Ask, 'code'>): Promise<Said>;
  ask(ask: Ask): Promise<Said>;
  /** The last answer of a script that can take longer than the 50 seconds after which one comes in any case. */
  end(said: Said, from?: Agent): Promise<Said>;
  /** Another agent, with a connector of its own. */
  agent(): Promise<Agent>;
  /** Judge something. `seen` is printed if it is wrong. */
  is(right: boolean, what: string, seen?: unknown): void;
  has(text: string, pattern: RegExp, what: string): void;
  hasNot(text: string, pattern: RegExp, what: string): void;
  /** What the pages of this check reported. */
  told(what: string): {
    readonly token: string;
    readonly path: string;
    readonly host: string;
    readonly data: unknown;
    readonly at: number;
  }[];
  /** The same, a moment later if need be: a report can come after the answer. */
  heard(what: string, times?: number): Promise<boolean>;
  hits(path: string): Bench['site']['hits'];
}

export function set(
  name: string,
  parts: { options?: SetOptions; pages?: Pages; routes?: Routes; checks: readonly Check[] },
): TestSet {
  return {
    name,
    options: parts.options ?? {},
    pages: parts.pages ?? {},
    routes: parts.routes ?? {},
    checks: parts.checks,
  };
}

export function check(
  name: string,
  run: (t: Test) => Promise<void>,
  o: { alone?: boolean; within?: number; only?: Kind } = {},
): Check {
  return {
    name,
    run,
    alone: o.alone ?? false,
    within: Math.max(LIMIT.timeout, SLOWER * (o.within ?? 0)),
    ...(o.only && { only: o.only }),
  };
}

/** A text as it stands in a script. */
export const js = (x: unknown): string => JSON.stringify(x);

/** The field of something a page reported. */
export const field = (x: unknown, name: string): unknown =>
  typeof x === 'object' && x !== null && name in x ? Object.entries(x).find(([k]) => k === name)?.[1] : undefined;
