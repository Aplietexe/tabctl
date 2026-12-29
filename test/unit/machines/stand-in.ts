// A small program in the place of the real one: it answers `run` with fixed parts and keeps a record of what ran, so that
// a test can count. The rules of wire.ts hold here too: the same number never runs twice.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { serve } from '../../../src/program/server.ts';
import type { Server } from '../../../src/program/server.ts';
import type { ProfileId } from '../../../src/shared/names.ts';
import { newKey } from '../../../src/shared/reach.ts';
import type { Run, Running } from '../../../src/shared/reach.ts';
import type { Answer, Ask, AskRun } from '../../../src/shared/wire.ts';

export function replaceNow(file: string, text: string): void {
  writeFileSync(`${file}.new`, text);
  renameSync(`${file}.new`, file);
}

export interface StandIn extends Server {
  readonly profile: ProfileId;
  readonly asked: Ask[];
  /** It answers once what `tell` gives has come. */
  onAsk(tell: (ask: Ask) => unknown): void;
  /** The one that followed it after an update. */
  readonly next: () => StandIn | undefined;
  /** Numbers of the jobs that ran, in order. */
  readonly ran: () => string[];
}

export interface Options {
  readonly home: string;
  readonly profile?: string;
  readonly labels?: readonly string[];
  readonly version?: string;
  readonly data?: string;
  readonly folder?: string;
  /** False: `run` is called each time, also for a number it had before. For scripts that did not run yet. */
  readonly once?: boolean;
  /** Names of jobs that do not end. An update has to wait for them. */
  readonly busy?: readonly string[];
  /** Requests that it says no to, for as long as they are in here. */
  readonly refuses?: ReadonlySet<Ask['ask']>;
  /** It says that its scripts wait once this is over. */
  readonly getsReady?: Promise<unknown>;
  /** How long it says that it waits for the new version once it was told to switch. */
  readonly leftMs?: number;
  /** It promises to end, and then never does. */
  readonly staysSilent?: boolean;
  /** While this is true, whoever collects or stops is sent on to the next version. */
  readonly switching?: () => boolean;
  readonly run?: (ask: AskRun) => Promise<Answer> | Answer;
  /** What it says of any job. */
  readonly collected?: (ask: Extract<Ask, { ask: 'collect' }>) => Answer;
  /** The process that it says is its browser. */
  readonly browserRun?: Run;
}

export async function startStandIn(options: Options): Promise<StandIn> {
  const { home, version = '0.0.0', data, folder } = options;
  const profile = (options.profile ?? 'p1') as ProfileId;
  const key = newKey();
  const asked: Ask[] = [];
  let tell: (ask: Ask) => unknown = () => {};
  const jobs = new Map<string, Promise<Answer>>();
  const record = path.join(home, `ran-${profile}.json`);
  const started: string[] = [];

  const handle = async (ask: Ask): Promise<Answer> => {
    asked.push(ask);
    await tell(ask);
    if (options.refuses?.has(ask.ask)) return { ok: false, parts: [{ text: `it is not ready to ${ask.ask}` }] };
    if (ask.ask === 'run') {
      let job = options.once === false ? undefined : jobs.get(ask.job);
      if (!job) {
        started.push(ask.job);
        writeFileSync(record, JSON.stringify(started));
        const run = options.run ?? (() => ({ ok: true, parts: [{ text: `ran ${ask.code}` }] }));
        job = Promise.resolve(run(ask));
        jobs.set(ask.job, job);
      }
      return job;
    }
    if (options.switching?.() && (ask.ask === 'collect' || ask.ask === 'stop'))
      return { ok: false, parts: [], again: 'updating' };
    if (ask.ask === 'collect' && options.collected) return options.collected(ask);
    if (ask.ask === 'collect')
      return jobs.get(ask.job) ?? { ok: false, parts: [{ line: 'unknown' }], unknownJob: true };
    if (ask.ask === 'stop')
      return jobs.has(ask.job)
        ? { ok: true, parts: [{ line: `stopped ${ask.job}` }] }
        : { ok: false, parts: [], unknownJob: true };
    if (ask.ask === 'hold') await options.getsReady;
    if (ask.ask === 'hold' && options.busy?.length)
      return { ok: false, parts: options.busy.map((name) => ({ line: name })) };
    if (ask.ask === 'switch') {
      if (!options.staysSilent) void follow(ask.to);
      return { ok: true, parts: [], leftMs: options.leftMs ?? 10_000 };
    }
    if (ask.ask === 'list')
      return { ok: true, parts: [...jobs.keys()].map((job) => ({ line: `${ask.at}/job-${job}` })) };
    return { ok: true, parts: [] };
  };
  let next: StandIn | undefined;
  let closed = false;
  const inUse = () => readFileSync(path.join(home, 'current'), 'utf8').trim();
  /** It ends once that version is in use, and the browser starts the one that is current by then. */
  const follow = async (to: string | undefined) => {
    while (to !== undefined && inUse() !== to && !closed) await new Promise((later) => setTimeout(later, 10));
    if (!closed) next = await startStandIn({ ...options, version: inUse() });
  };
  const server = await serve(key, version, handle, (what) => console.error(what));

  const { browserRun } = options;
  const its = {
    port: server.port,
    key,
    browser: 'chrome' as const,
    profile,
    version,
    ...(browserRun && { browserRun }),
  };
  const running: Running = { pid: process.pid, began: Date.now(), ...its };
  mkdirSync(path.join(home, 'run'), { recursive: true });
  mkdirSync(path.join(home, 'profiles'), { recursive: true });
  // Whole at once, as a program does it: whoever waits for the next one reads it all the time.
  replaceNow(path.join(home, 'run', `${profile}.json`), JSON.stringify(running));
  const known = { profile, browser: 'chrome', data, folder, labels: options.labels ?? ['Default'] };
  replaceNow(path.join(home, 'profiles', `${profile}.json`), JSON.stringify(known));
  return {
    port: server.port,
    close: async () => {
      closed = true;
      await Promise.all([server.close(), next?.close()]);
    },
    next: () => next,
    profile,
    asked,
    onAsk: (listener) => {
      tell = listener;
    },
    ran: () => {
      try {
        return JSON.parse(readFileSync(record, 'utf8')) as string[];
      } catch {
        return [];
      }
    },
  };
}
