// Runs scripts as the program does, in a process of its own, with nothing where the browser would be. What they do to the
// process, to its console and to each other is real. Limits are short.
import { writeFileSync } from 'node:fs';
import type { BrowserContext } from 'playwright-core';
import type { Browser } from '../../../src/program/browser.ts';
import { lineOf, messageOf } from '../../../src/program/scripts/code.ts';
import { Guard } from '../../../src/program/scripts/guard.ts';
import { Listeners } from '../../../src/program/scripts/listeners.ts';
import type { Tools } from '../../../src/program/scripts/names.ts';
import { catchEverything, protectProcess } from '../../../src/program/scripts/process.ts';
import { Runner } from '../../../src/program/scripts/runner.ts';
import type { Script } from '../../../src/program/scripts/script.ts';
import { whose } from '../../../src/program/scripts/whose.ts';
import type { JobId } from '../../../src/shared/names.ts';

/** `stopAfter`: milliseconds from the start. */
export interface Order {
  readonly text: string;
  readonly stopAfter?: number;
}
export interface Outcome {
  readonly how: string;
  readonly gave?: unknown;
  readonly error?: string;
  readonly line?: number | undefined;
  readonly notes: readonly string[];
  readonly asides: readonly string[];
}
export interface Asked {
  readonly scripts: readonly Order[];
  readonly to: string;
  readonly blocked: string;
}

const { scripts, to, blocked } = JSON.parse(process.argv[2] ?? '') as Asked;
const outcomes = new Map<JobId, Outcome>();
const notes = new Map<JobId, string[]>();
const lost: string[] = [];
const noteOf = (script: Script): string[] => {
  const known = notes.get(script.job) ?? [];
  notes.set(script.job, known);
  return known;
};

catchEverything((error) => lost.push(messageOf(error)));
protectProcess((text) => {
  const script = whose();
  if (script) noteOf(script).push(text);
  else lost.push(text);
});

const listeners = new Listeners({
  tabOf: () => undefined,
  isOf: () => false,
  hearConsole: async () => {},
  listened: () => {},
});
const nothing = {} as BrowserContext;
const browser = { context: nothing } as Browser;
const refuse = (): never => {
  throw new Error('There is no browser here.');
};
const guard = new Guard(blocked, (job, line, forMs) => runner.frozen(job, line, forMs), {
  turn: 800,
  hopeless: 2_500,
});
const runner = new Runner({
  watch: () => guard.watch(),
  hands: {
    browser,
    listeners,
    isOf: () => false,
    newTab: refuse,
    closeTab: refuse,
    ask: (_ends, _page, _loads, run) => run(),
    act: refuse,
    learn: refuse,
    runs: refuse,
    hasRead: refuse,
    leaves: refuse,
    answer: refuse,
  },
  tools: {
    log: (script: Script, values: readonly unknown[]) => void noteOf(script).push(values.join(' ')),
    store: () => ({}),
    open: async (_script: Script, url: string) => {
      await new Promise((next) => setTimeout(next, 1));
      throw new Error(`open: ${url} was not found`);
    },
  } as unknown as Tools,
  listeners,
  began: () => {},
  use: refuse,
  ended: () => {},
  report: async (script, end) => {
    // Whatever it left behind has a moment to show itself.
    await new Promise((next) => setTimeout(next, 200));
    outcomes.set(script.job, {
      how: end.how,
      ...(end.how === 'finished' && { gave: end.gave }),
      ...(end.how === 'failed' && { error: messageOf(end.error), line: lineOf(script.order, end.error)?.number }),
      ...(end.how === 'frozen' && end.at && { line: end.at.number }),
      notes: noteOf(script),
      asides: script.asides.map(({ error }) => messageOf(error)),
    });
    return { ok: true, notes: [], tabs: [] };
  },
  over: async () => {},
  answered: () => {},
});

const jobs = scripts.map((_, at) => `script${at}` as JobId);
await Promise.all(
  scripts.map(({ text, stopAfter }, at) => {
    const job = jobs[at] ?? ('' as JobId);
    if (stopAfter !== undefined) setTimeout(() => runner.stop(job, 'agent'), stopAfter);
    return runner.run({ job, text, at: 'here/chrome', tab: undefined, files: [] });
  }),
);
writeFileSync(to, JSON.stringify({ outcomes: jobs.map((job) => outcomes.get(job)), lost }));
process.exit(0);
