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
const GUARD_ACK_MS = 1_000;

export function watcher(program: string, args: readonly string[], order?: 'windows' | 'linux'): FrontWatch {
  const child = spawn(program, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  child.unref();
  const ready = Promise.withResolvers<void>();
  setTimeout(ready.resolve, READY_MS).unref();
  let before: PromiseWithResolvers<number> | undefined;
  let stopped = false;
  let started = false;
  createInterface({ input: child.stderr }).on('line', (line) => {
    if (line === 'ready') {
      started = true;
      ready.resolve();
    }
    if (line === 'before' || line.startsWith('guarded ')) {
      before?.resolve(Number(line.slice(8)));
      if (order === 'linux') before = undefined;
    }
  });
  // A lost or late helper must neither move a window from an old list nor hold up every tab that follows.
  const ended = () => {
    stopped = true;
    ready.resolve();
    before?.resolve(0);
    before = undefined;
  };
  child.on('error', ended);
  child.stdin.on('error', ended);
  child.once('close', (code) => {
    ended();
    if (order === 'linux' && code !== 0 && child.pid) {
      const clean = spawn(program, [...args, String(child.pid)], { stdio: 'ignore' });
      clean.on('error', () => {});
      clean.unref();
    }
  });
  let active = 0;
  let pendingTitle: string | null = null;
  const beforeAction = async (title: string | null = null) => {
    if (order === 'linux') await ready.promise;
    while (before && pendingTitle !== null && pendingTitle !== title) {
      const earlier = before;
      await earlier.promise;
      if (before === earlier) return { guardedUntil: 0, release: () => {} };
    }
    if (stopped) return { guardedUntil: 0, release: () => {} };
    if (!before) {
      before = Promise.withResolvers<number>();
      const timeout = order === 'linux' ? setTimeout(before.resolve, GUARD_ACK_MS, 0) : setTimeout(ended, READY_MS);
      timeout.unref();
      void before.promise.then(() => clearTimeout(timeout));
      pendingTitle = title;
      const suffix = title === null ? '' : ' ' + Buffer.from(title).subarray(0, 40).toString('base64');
      child.stdin.write(order === 'linux' ? `before ${Date.now() + GUARD_ACK_MS}${suffix}\n` : 'before\n');
    }
    const ours = before;
    if (order === 'linux') active++;
    const guardedUntil = await ours.promise;
    return {
      guardedUntil,
      release() {
        if (order === 'linux') {
          if (--active === 0 && !stopped) child.stdin.write('after\n');
        } else if (before === ours) {
          before = undefined;
          child.stdin.write('after\n');
        }
      },
    };
  };
  const giveBack = (at = Date.now(), started = at) =>
    void child.stdin.write(order === 'linux' ? `back ${at} ${started}\n` : 'back\n');
  return {
    ready: ready.promise,
    get stopped() {
      return order === 'linux' && started && stopped;
    },
    ...(order && { creating: async () => (await beforeAction()).release }),
    ...(order === 'linux' && {
      pressing: beforeAction,
      focused: (at: number | 'person', started?: number) =>
        at === 'person' ? void child.stdin.write('person\n') : giveBack(at, started),
    }),
    giveBack,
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
