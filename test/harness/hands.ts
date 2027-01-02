// The person's hands: real keys, clicks and turns of the wheel, which come from the system and not from the browser. And
// what the system itself says is on the screen.
import { type ChildProcess, execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { until } from './outside.ts';
import { note } from './record.ts';
import type { Front } from './whereabouts.ts';

export interface Hands {
  /** In points of the screen, which pages count in too. */
  move(x: number, y: number): Promise<void>;
  /** Quickly one after the other: twice is a double click. */
  click(times?: number): Promise<void>;
  /** Holds the button for as long as `work` takes, as when something is dragged or selected. */
  hold(work: () => Promise<void>): Promise<void>;
  wheel(way: 'up' | 'down'): Promise<void>;
  /** One after the other, on a US keyboard. What needs the Shift key gets it. */
  press(...keys: readonly string[]): Promise<void>;
  /** 40 keys a second. */
  type(text: string): Promise<void>;
  /** To the one before, with Alt and Tab, or Command and Tab. */
  switches(): Promise<void>;
  /** The window that has the keyboard. On macOS it can be behind that of another app. */
  front(): Promise<string>;
  /** Writes down each window that comes to the front, as `front` says it, and when, until it is stopped. */
  follow(): Promise<{ readonly fronts: readonly Front[]; stop(): void }>;
  /** The window in front fills the screen and stays above all others, whatever opens. */
  cover(): Promise<void>;
  /**
   * How many windows are on the screen. Lists, menus and pickers are windows too. On macOS only those of the app in front:
   * the system has some that come and go, and that nobody sees.
   */
  windows(): Promise<number>;
  /** Every app that comes to the front while `work` goes on, with when, in ms from its start. */
  appsInFront(work: () => Promise<unknown>): Promise<readonly { readonly at: number; readonly app: string }[]>;
}

const KEY_MS = 25;
const SHIFTED = /^[A-Z~!@#$%^&*()_+{}|:"<>?]$/;

// --- Linux: xdotool, on the screen that belongs to one browser

/** With the Shift key held, what is on the key itself. */
const X_NAMES: Readonly<Record<string, string>> = { Backspace: 'BackSpace', ' ': 'space', '!': '1' };

/** The button goes up in any case: what it was pressed on hears every move until then. */
async function holding(button: (way: 'down' | 'up') => Promise<void>, work: () => Promise<void>): Promise<void> {
  await button('down');
  try {
    await work();
  } finally {
    await button('up');
  }
}

export function handsOnLinux(env: Readonly<Record<string, string>>): Hands {
  const options = { env: { ...process.env, ...env }, encoding: 'utf8' } as const;
  const run = (program: string, ...args: readonly string[]): Promise<string> =>
    new Promise((done, fail) =>
      execFile(program, args, options, (error, text) => (error ? fail(error) : done(text.trim()))),
    );
  const x = async (...args: readonly string[]): Promise<void> => {
    note('hands', args.join(' '));
    await run('xdotool', ...args);
  };
  return {
    move: (to, down) => x('mousemove', String(Math.round(to)), String(Math.round(down))),
    click: (times = 1) => x('click', '--repeat', String(times), '--delay', '60', '1'),
    hold: (work) => holding((way) => x(`mouse${way}`, '1'), work),
    wheel: (way) => x('click', way === 'down' ? '5' : '4'),
    press: (...keys) =>
      x(
        ...keys.flatMap((key) => {
          if (!SHIFTED.test(key)) return ['key', X_NAMES[key] ?? key];
          return ['keydown', 'shift', 'key', X_NAMES[key] ?? key.toLowerCase(), 'keyup', 'shift'];
        }),
      ),
    type: (text) => x('type', '--delay', String(KEY_MS), text),
    front: async () => {
      // None has the keyboard for a moment when one loses it before the other gets it.
      for (let left = 20; left > 0; left--) {
        const window = await run('xdotool', 'getactivewindow').catch(() => undefined);
        if (window !== undefined) return window;
        await new Promise((later) => setTimeout(later, 100));
      }
      return run('xdotool', 'getactivewindow');
    },
    cover: async () => {
      await run('wmctrl', '-r', ':ACTIVE:', '-b', 'add,above,fullscreen');
    },
    windows: async () =>
      (await run('xwininfo', '-root', '-tree')).split('\n').filter((line) => /^\s+0x/.test(line)).length,
    switches: () => x('keydown', 'alt', 'key', 'Tab', 'keyup', 'alt'),
    appsInFront: () => Promise.reject(Error('Every browser has a screen of its own here, with no other app.')),
    follow: () => Promise.reject(Error('Here nobody asks for it.')),
  };
}

// --- Windows and macOS: a small helper that stays, because starting one takes longer than what it does

const HELPERS: Readonly<Record<string, readonly string[]>> = {
  win32: ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'hands.windows.ps1'],
  darwin: ['/usr/bin/osascript', '-l', 'JavaScript', 'hands.macos.js'],
};

class Helper {
  readonly #process: ChildProcess;
  readonly #waiting: ((answer: string) => void)[] = [];
  /** What it said without being asked. */
  readonly more: string[] = [];
  #errors = '';

  constructor() {
    const [program = '', ...args] = HELPERS[process.platform] ?? [];
    const file = fileURLToPath(new URL(args.pop() ?? '', import.meta.url));
    this.#process = spawn(program, [...args, file], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.#process.stderr?.on('data', (text: Buffer) => (this.#errors += text.toString()));
    if (this.#process.stdout)
      createInterface({ input: this.#process.stdout }).on('line', (line) => {
        const answer = this.#waiting.shift();
        if (answer) answer(line);
        else this.more.push(line);
      });
    this.#process.once('exit', () => this.#waiting.splice(0).forEach((done) => done('failed: it ended')));
  }

  /** One line there, one line back. */
  async ask(what: string, ...args: readonly (string | number)[]): Promise<string> {
    const answer = await new Promise<string>((done) => {
      this.#waiting.push(done);
      this.#process.stdin?.write(`${[what, ...args].join(' ')}\n`);
    });
    if (answer.startsWith('failed')) throw Error(`The hands could not ${what}. ${answer} ${this.#errors}`);
    return answer;
  }
  stop = (): void => void this.#process.kill();
}

export function handsOfHelper(): { readonly hands: Hands; stop(): void } {
  const helper = new Helper();
  const does = async (what: string, ...args: readonly (string | number)[]): Promise<void> => {
    note('hands', [what, ...args].join(' '));
    await helper.ask(what, ...args);
  };
  const key = (name: string): string => `${SHIFTED.test(name) ? 'shift' : 'plain'}:${name === ' ' ? 'Space' : name}`;
  return {
    stop: helper.stop,
    hands: {
      move: (x, y) => does('move', Math.round(x), Math.round(y)),
      click: (times = 1) => does('click', times),
      hold: (work) => holding((way) => does('button', way), work),
      wheel: (way) => does('wheel', way),
      press: (...keys) => does('keys', 0, ...keys.map(key)),
      type: (text) => does('keys', KEY_MS, ...Array.from(text, key)),
      switches: () => does('switches'),
      front: () => helper.ask('front'),
      async follow() {
        const watcher = new Helper();
        await watcher.ask('follow');
        return {
          get fronts() {
            return watcher.more.map((line) => JSON.parse(line) as Front);
          },
          stop: watcher.stop,
        };
      },
      cover: () => does('cover'),
      windows: async () => Number(await helper.ask('windows')),
      async appsInFront(work) {
        // Another one, because it looks all the time.
        const watcher = new Helper();
        try {
          await watcher.ask('watch');
          const start = Date.now();
          await work();
          const seen = watcher.more.map((line) => JSON.parse(line) as { at: number; app: string });
          for (const { app, at } of seen) note('hands', `in front: ${app}`, start + Math.round(at));
          return seen;
        } finally {
          watcher.stop();
        }
      },
    },
  };
}

/**
 * A browser that a person starts comes to the front, because they clicked on it. After a click somewhere else, such as the
 * last one of the check before, Windows keeps it behind, and then its pages hear no mouse.
 */
export async function comesToFront(start: () => Promise<void>): Promise<void> {
  if (process.platform !== 'win32') return start();
  const helper = new Helper();
  const before = await helper.ask('lock', 0);
  try {
    await start();
    await until('Chrome is in front', async () => (await helper.ask('app')) === 'chrome');
  } finally {
    await helper.ask('lock', before);
    helper.stop();
  }
}

/** From the left, from the top, how wide, how high. */
type Place = readonly [number, number, number, number];
/**
 * Puts an app of the person in front of the browser. `place`: that of its window, and its size. macOS lets nobody choose
 * it.
 */
export async function openAnotherApp(place: Place = [200, 50, 700, 500]): Promise<{
  place(): Promise<Place>;
  /** On Windows, Chrome's windows from front to back, without giving any of them the keyboard. */
  readonly chromeWindows?: () => Promise<readonly string[]>;
  /**
   * From now on Windows keeps other programs from coming to the front while the person is busy in one, as it always does. Until
   * then they can, as when nobody has touched anything for 200 s.
   */
  isBusy(): Promise<void>;
  close(): Promise<void>;
}> {
  if (process.platform === 'darwin') {
    // macOS refuses while the one of the time before is still ending
    await until('the calculator opens', () => spawnSync('/usr/bin/open', ['-a', 'Calculator']).status === 0);
    return {
      place: async () => {
        const helper = new Helper();
        const [x = 0, y = 0, width = 0, height = 0] = (await helper.ask('place')).split(' ').map(Number);
        helper.stop();
        return [x, y, width, height];
      },
      isBusy: async () => {},
      close: async () => void execFileSync('/usr/bin/pkill', ['-x', 'Calculator']),
    };
  }
  // Windows keeps programs from coming to the front for 200 s after the last key. Later they can, and here at once.
  const helper = new Helper();
  const before = await helper.ask('lock', 0);
  await helper.ask('alone', 'notepad');
  const app = spawn('notepad.exe', { stdio: 'ignore' });
  await new Promise((done, fail) => app.once('spawn', () => done(null)).once('error', fail));
  await helper.ask('place', app.pid ?? 0, ...place);
  return {
    place: async () => place,
    chromeWindows: async () => (await helper.ask('chrome')).split(' '),
    isBusy: async () => {
      await helper.ask('lock', before);
    },
    close: async () => {
      app.kill();
      await helper.ask('back');
      await helper.ask('lock', before);
      helper.stop();
    },
  };
}
