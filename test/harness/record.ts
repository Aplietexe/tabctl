// What happened during a test, with times: what passed between the browser and the program, what the sites were asked and
// told, what the test itself did and waited for, and when the computer was busy. When a test fails it is written down, so
// that one failure is enough to see why, also one on a computer that is gone afterwards.
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { inspect } from 'node:util';
import type { Entry } from './gate.ts';

interface Moment {
  readonly t: number;
  readonly who: string;
  readonly what: string;
}

const FOLDER = path.join(import.meta.dirname, '../../test-results');
/** So many lines are printed. The file has all. */
const PRINTED = 60;
const moments: Moment[] = [];

export const note = (who: string, what: string, t = Date.now()): void => {
  moments.push({ t, who, what: shortened(what, 400) });
};

const shortened = (text: string, length: number): string =>
  text.length > length ? `${text.slice(0, length)}… (${text.length})` : text;
/** Scripts and pictures would hide the rest. What Playwright puts around each of our functions says nothing either. */
const brief = (value: unknown): string => {
  const text = (part: string): string => shortened(part.replace(/^\(utilityScript, .*?evaluate\(\w+, \w+, /s, ''), 120);
  return shortened(
    JSON.stringify(value, (_, part: unknown) => (typeof part === 'string' ? text(part) : part)) ?? '',
    400,
  );
};
/** Of what only ever repeats or adds to others. */
const DULL = /creencast|ExtraInfo$|policyUpdated|InteractiveTime/;
/** The browser's own numbers are long, and their ends tell them apart. */
const numbered = (tab: number | undefined): string => (tab === undefined ? '' : String(tab).slice(-4));

/** One line for each message, and with a reply how long it took. */
function passed(log: readonly Entry[]): Moment[] {
  const asked = new Map<string, { readonly t: number; readonly what: string }>();
  return log.flatMap(({ t, gate, to, message, late }) => {
    const held = late ? ` [passed on ${late} ms later]` : '';
    if ('id' in message) {
      const { tab, method, params, ...more } = message.give as { tab?: number; method?: string; params?: object };
      const what = `${numbered(tab)} ${method ?? message.op}`;
      asked.set(`${gate} ${message.id}`, { t, what });
      return DULL.test(what) ? [] : [{ t, who: to, what: `${what} ${brief(params ?? more)}${held}` }];
    }
    if ('reply' in message) {
      const { t: since = t, what = '?' } = asked.get(`${gate} ${message.reply}`) ?? {};
      if (DULL.test(what)) return [];
      const said = 'error' in message ? `failed: ${message.error}` : brief(message.result);
      return [{ t, who: to, what: `  after ${t - since} ms:${what} ${said}${held}` }];
    }
    if ('is' in message) {
      const { on, tab, method, params, ...more } = message.is as {
        on: string;
        tab?: number;
        method?: string;
        params?: object;
      };
      if (DULL.test(method ?? '')) return [];
      return [{ t, who: to, what: `${numbered(tab)} ${method ?? on} ${brief(params ?? more)}${held}` }];
    }
    return [];
  });
}

const EVERY_MS = 500;
/** Notes when this process got no time, and when the whole computer had none left. */
export function watchTheComputer(): void {
  const spent = () => {
    const all = cpus().map(({ times }) => times);
    const idle = all.reduce((sum, times) => sum + times.idle, 0);
    return { idle, all: all.reduce((sum, { user, nice, sys, irq }) => sum + user + nice + sys + irq, idle) };
  };
  let before = { t: Date.now(), ...spent() };
  setInterval(() => {
    const now = { t: Date.now(), ...spent() };
    const late = now.t - before.t - EVERY_MS;
    const busy = Math.round(100 * (1 - (now.idle - before.idle) / Math.max(1, now.all - before.all)));
    if (late > 200) note('computer', `this process stood still for ${late} ms, all processors ${busy} % busy`);
    else if (busy > 95) note('computer', `all processors ${busy} % busy`);
    before = now;
  }, EVERY_MS).unref();
}

/** What happened since then goes into a file, and the messages in full into another. `where`: names both. Gives the last lines. */
export function writeRecord(where: string, name: string, since: number, log: readonly Entry[], more = ''): string {
  const file = path.join(FOLDER, `${where} ${name}`.replace(/[^\w.-]+/g, '-').slice(0, 120));
  const all = [...moments, ...passed(log)].filter(({ t }) => t >= since).toSorted((a, b) => a.t - b.t);
  const lines = all.map(
    ({ t, who, what }) => `${((t - since) / 1000).toFixed(3).padStart(8)} ${who.padEnd(9)} ${what}`,
  );
  mkdirSync(FOLDER, { recursive: true });
  writeFileSync(`${file}.txt`, `${name}\n${lines.join('\n')}\n${more}\n`);
  const raw = log.filter(({ t }) => t >= since).map((entry) => JSON.stringify(entry));
  writeFileSync(`${file}.jsonl`, `${raw.join('\n')}\n`);
  const last = lines.slice(-PRINTED).map((line) => shortened(line, 230));
  return `${name}: the last ${last.length} of ${lines.length} lines of ${file}.txt\n${last.join('\n')}\n${more}`;
}

const ANSWERS_MS = 3_000;
/** What a test browser knows of itself. */
interface Recorded {
  readonly outside: { version(): Promise<object | null> };
  readonly host: { log(): readonly Entry[] };
  errors(): string;
}

/** For all tests of a file. `more`: what else helps, asked for when a test has failed. */
export function recordFailures(browser: () => Recorded | undefined, more?: () => Promise<string>): void {
  const { TABCTL_TEST_BROWSER: kind = '', TABCTL_TEST_ROUND: round = '1', TABCTL_TEST_SLOW: seed } = process.env;
  const since = new Map<string, number>();
  watchTheComputer();
  beforeEach((test) => {
    since.set((test as TestContext).fullName, Date.now());
  });
  afterEach(async (test) => {
    const { fullName: name, passed: isFine, error } = test as TestContext;
    if (isFine) return;
    note('test', `has failed: ${inspect(error?.cause ?? error)}`);
    const own = browser();
    const isUp = await Promise.race([own?.outside.version(), sleep(ANSWERS_MS, null, { ref: false })]);
    if (own && !isUp) note('browser', 'does not answer any more');
    const words = [isUp && (await more?.().catch(String)), own?.errors()].filter(Boolean).join('\n');
    const file = path.basename(process.argv[1] ?? '', '.test.ts');
    const where = [kind, file, round, ...(seed ? [`slow ${seed}`] : [])].join(' ');
    console.log(writeRecord(where, name, since.get(name) ?? 0, own?.host.log() ?? [], words));
  });
}
