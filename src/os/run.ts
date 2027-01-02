import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Place } from '../shared/channel.ts';
import type { FrontWatch, Process, System } from './system.ts';

export const output = (
  program: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): Promise<string | undefined> =>
  new Promise((done) => {
    const options = {
      timeout: 15_000,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, ...env },
    };
    execFile(program, args, options, (error, stdout) => done(error ? undefined : stdout.trim()));
  });

export const startAlone = (
  program: string,
  args: readonly string[],
  env: Readonly<Record<string, string>> = {},
): Promise<void> =>
  new Promise((started, failed) => {
    const child = spawn(program, args, { detached: true, stdio: 'ignore', env: { ...process.env, ...env } });
    child.once('error', failed);
    child.once('spawn', () => {
      child.unref();
      started();
    });
  });

export const helper = (name: string): string => fileURLToPath(new URL(name, import.meta.url));

/** On a Windows inside a VM it takes a second to start. */
const READY_MS = 15_000;

type Whose = Awaited<ReturnType<NonNullable<FrontWatch['whose']>>>;
export function watcher(program: string, args: readonly string[], order?: 'windows'): FrontWatch {
  const child = spawn(program, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  child.unref();
  const [ready, ended] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  setTimeout(ready.resolve, READY_MS).unref();
  /** It answers one after the other. */
  const questions: ((answer: Whose) => void)[] = [];
  const listeners: ((at: Place | null) => void)[] = [];
  const whenUnknown: (() => void)[] = [];
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (line === 'ready') ready.resolve();
    const [is = '', ...place] = line.split(' ');
    const [left, top, width, height] = place.map(Number);
    const at = height === undefined ? null : { left: left!, top: top!, width: width!, height };
    if (is === 'bring') for (const listener of listeners) listener(at);
    else if (is === 'ask') for (const listener of whenUnknown) listener();
    else if (is === 'person' || is === 'back' || is === 'away') questions.shift()?.({ is, at });
  });
  // Without it, the front is not given back. That is no reason to stop.
  const ends = (): void => {
    ready.resolve();
    ended.resolve();
    for (const answers of questions.splice(0)) answers(undefined);
  };
  child.on('error', ends);
  child.stdin.on('error', ends);
  child.once('close', ends);
  const says = (line: string): void => void child.stdin.write(`${line}\n`);
  return {
    ready: ready.promise,
    ended: ended.promise,
    whose: (kind, { left, top, width, height }) => {
      if (!child.stdin.writable) return Promise.resolve(undefined);
      return new Promise((answers) => {
        questions.push(answers);
        says(['whose', kind, left, top, width, height].join(' '));
      });
    },
    onBring: (listener) => void listeners.push(listener),
    onUnknown: (listener) => void whenUnknown.push(listener),
    ...(order === 'windows' && {
      putsUnder: ({ width, height } = { width: 0, height: 0 }) => says(`under ${width} ${height}`),
    }),
    giveBack: () => says('back'),
    stop: () => void child.stdin.end(),
  };
}

/** macOS keeps the time as it was. */
export async function beganByPs(pid: number): Promise<number | undefined> {
  const text = await output('ps', ['-o', 'lstart=', '-p', String(pid)], { LC_ALL: 'C', TZ: 'UTC' });
  const time = Date.parse(`${text} UTC`);
  return Number.isNaN(time) ? undefined : time;
}

export async function lineageByPs(first: number, beganAt: System['began']): Promise<readonly Process[]> {
  const all: Process[] = [];
  for (let pid = first; all.length < 3 && pid > 1;) {
    const [text, began] = await Promise.all([
      output('ps', ['-ww', '-o', 'ppid=,command=', '-p', String(pid)]),
      beganAt(pid),
    ]);
    const found = /^\s*(\d+)\s+(.*)$/s.exec(text ?? '');
    if (!found || began === undefined) break;
    all.push({ pid, began, text: found[2] ?? '' });
    pid = Number(found[1]);
  }
  return all;
}

export const profileFlags = (at?: { readonly data?: string; readonly folder?: string }): readonly string[] => [
  ...(at?.data === undefined ? [] : [`--user-data-dir=${at.data}`]),
  ...(at?.folder === undefined ? [] : [`--profile-directory=${at.folder}`]),
];
