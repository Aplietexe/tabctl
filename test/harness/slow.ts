// What a slow or busy computer does, by chance but not by luck: a number decides all of it. Of three numbers in a row one
// makes messages late, one stops processes of the browser now and then, and one does both.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { note } from './record.ts';

/**
 * Between the browser and the program. Each direction keeps its order, but a message can overtake those of the other one, as
 * when one of the two sides gets no time. Each number makes other kinds of messages late. Were they all late alike,
 * everything would just take longer. `kind`: of the message. Gives how long to hold this one, in ms. `most`: longer than
 * anything here waits that decides something by the clock, but a check of what gives up after a while needs it shorter.
 */
export function slowness(seed: number, most = 2_500): (kind: string, now: number) => number {
  if (seed % 3 === 2) return () => 0;
  const random = randomFrom(seed);
  const usual = [0, 5, 30, 100][Math.floor(random() * 4)] ?? 0;
  const late = new Map<string, number>();
  let free = 0;
  return (kind, now) => {
    let ms = late.get(kind);
    if (ms === undefined) {
      // Not from the order in which the kinds come: that differs from run to run.
      const own = randomFrom(createHash('sha256').update(`${seed} ${kind}`).digest().readInt32LE());
      late.set(kind, (ms = own() < 1 / 6 ? longTime(own()) : 0));
    }
    // Now and then any message is.
    if (random() < 1 / 200) ms = longTime(random());
    ms = Math.min(ms, most);
    const short = -usual * Math.log(1 - random());
    if (!ms || now < free) return Math.round(short);
    // Everything behind it waits too. So a third of the time at most, or nothing would ever be done.
    free = now + ms * 3;
    return Math.round(ms);
  };
}

/** From 0.3 to 6 s, short ones more often. */
const longTime = (chance: number): number => 300 * 20 ** chance;

/**
 * A page, an extension or the browser itself stands still for a moment while the others go on. Only on Linux, where a test
 * browser has no processes that others use.
 */
export function pauseProcesses(browser: number, seed: number): void {
  if (seed % 3 === 1 || process.platform !== 'linux') return;
  const random = randomFrom(seed);
  let stopped: number | undefined;
  const signal = (to: number, what: 'SIGSTOP' | 'SIGCONT'): void => {
    try {
      process.kill(to, what);
    } catch {
      // It has ended meanwhile.
    }
  };
  const next = (): void => {
    const all = withChildren(browser);
    if (!all.length) return;
    stopped = all[Math.floor(random() * all.length)] ?? browser;
    signal(stopped, 'SIGSTOP');
    // From 5 ms to 1 s, short ones more often.
    const ms = 5 * 200 ** random();
    if (ms > 200) note('computer', `process ${stopped} (${kindOf(stopped)}) stands still for ${Math.round(ms)} ms`);
    const until = setTimeout(goOn, ms);
    until.unref();
  };
  const goOn = (): void => {
    if (stopped !== undefined) signal(stopped, 'SIGCONT');
    stopped = undefined;
    setTimeout(next, 100 * random()).unref();
  };
  process.once('exit', goOn);
  goOn();
}

/** What a process of the browser is for. Its own one has no such word. */
function kindOf(pid: number): string {
  try {
    const words = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    return /extension-process/.test(words) ? 'extension' : (/--type=([\w-]+)/.exec(words)?.[1] ?? 'browser');
  } catch {
    return 'ended';
  }
}

/** Nothing once it has ended. */
function withChildren(browser: number): readonly number[] {
  const parents = readdirSync('/proc').flatMap((name) => {
    if (!/^\d+$/.test(name)) return [];
    try {
      // The name of the program stands in brackets and can have spaces.
      const [state = '', parent] = readFileSync(`/proc/${name}/stat`, 'utf8').split(') ').at(-1)?.split(' ') ?? [];
      return state === 'Z' ? [] : [[Number(name), Number(parent)] as const];
    } catch {
      return [];
    }
  });
  const found = parents.filter(([pid]) => pid === browser).map(([pid]) => pid);
  for (const one of found) found.push(...parents.filter(([, parent]) => parent === one).map(([pid]) => pid));
  return found;
}

/** The same numbers for the same seed (mulberry32). */
function randomFrom(seed: number): () => number {
  let state = Math.imul(seed, 0x9e3779b1) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}
