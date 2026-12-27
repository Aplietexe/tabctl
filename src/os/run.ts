import { execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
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

/**
 * A helper that says "away" and "here" as another app or the browser is in front, and "ready" once it looks. It takes a
 * line for each time the front is to be given back, and ends with its input.
 */
export function watcher(program: string, args: readonly string[]): FrontWatch {
  const child = spawn(program, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  // Without it, the front is not given back. That is no reason to stop.
  child.on('error', () => {});
  child.stdin.on('error', () => {});
  child.unref();
  const { promise: ready, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, READY_MS).unref();
  let away: boolean | undefined;
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (line === 'ready') resolve();
    if (line === 'away' || line === 'here') away = line === 'away';
  });
  child.once('error', () => resolve());
  child.once('close', () => {
    away = undefined;
    resolve();
  });
  return {
    ready,
    get away() {
      return away;
    },
    giveBack: () => void child.stdin.write('back\n'),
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
