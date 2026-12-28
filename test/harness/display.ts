// On Linux each test browser gets a screen of its own, so that several can run at once and each has its own focus, mouse
// and keyboard. On Windows and macOS there is one, and tests run one after the other.
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { type Hands, handsOfHelper, handsOnLinux } from './hands.ts';
import { note } from './record.ts';

export interface Display {
  readonly env: Readonly<Record<string, string>>;
  readonly hands: Hands;
  stop(): void;
}

export async function startDisplay(): Promise<Display> {
  if (process.platform !== 'linux') return { env: {}, ...handsOfHelper() };
  // -displayfd: it takes a free number and says which. -r: a key does not repeat when a busy computer is slow to let it go.
  const screen = spawn('Xvfb', ['-r', '-displayfd', '3', '-screen', '0', '1400x1000x24', '-nolisten', 'tcp'], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
  });
  const number = await new Promise<string>((done, fail) => {
    screen.on('error', fail);
    screen.stdio[3]?.on('data', (text: Buffer) => done(text.toString().trim()));
  });
  const env = { DISPLAY: `:${number}` };
  // without a window manager no window has the focus
  const manager: ChildProcess = spawn('openbox', [], { stdio: 'ignore', env: { ...process.env, ...env } });
  noteFront({ ...process.env, ...env });
  return {
    env,
    hands: handsOnLinux(env),
    stop: () => {
      manager.kill();
      screen.kill();
    },
  };
}

/** Writes down each window that comes to the front. It ends with the screen. */
export function noteFront(env: NodeJS.ProcessEnv, changed?: (window: number) => void): void {
  const spy = spawn('xprop', ['-root', '-spy', '_NET_ACTIVE_WINDOW'], { stdio: ['ignore', 'pipe', 'ignore'], env });
  spy.unref();
  createInterface({ input: spy.stdout }).on('line', (line) => {
    const window = /0x[1-9a-f][0-9a-f]*/.exec(line)?.[0];
    changed?.(Number(window ?? 0));
    if (!window) return note('screen', 'no window is in front');
    const at = Date.now();
    execFile('xdotool', ['getwindowname', window], { env }, (_, title) => {
      note('screen', `in front since ${Date.now() - at} ms: ${window} ${title.trim()}`);
    });
  });
}
