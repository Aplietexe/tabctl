// On Linux each test browser gets a screen of its own, so that several can run at once and each has its own focus, mouse
// and keyboard. On Windows and macOS there is one, and tests run one after the other.
import { type ChildProcess, spawn } from 'node:child_process';
import { type Hands, handsOfHelper, handsOnLinux } from './hands.ts';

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
  return {
    env,
    hands: handsOnLinux(env),
    stop: () => {
      manager.kill();
      screen.kill();
    },
  };
}
