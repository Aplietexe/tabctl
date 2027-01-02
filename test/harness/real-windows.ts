// A real window manager on a screen of its own, with plain windows that do what a test says.
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { dlopen } from 'node:ffi';
import { promisify } from 'node:util';
import { NONE, type Win } from '../../src/core/names.ts';
import { type Running, startManager } from './managers.ts';
import type { ScreenEvent } from '../../src/os/x11.ts';
import { type Act, type Acts, type OfApps, ofProgram, type View, viewOf } from './window-acts.ts';
import { BROWSER_APP, type Manager } from './window-manager.ts';

const run = promisify(execFile);
const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
type Screen = typeof import('../../src/os/x11.ts');

const [WIDE, HIGH] = [320, 300];
/** None covers another as long as there are no more. */
const PLACES = Array.from({ length: 12 }, (_, i) => [20 + (i % 4) * WIDE, 40 + Math.floor(i / 4) * HIGH] as const);
/** There is no window. The mouse waits here, because a list that comes up under it can take what is under it. */
const CORNER = [1390, 990];

/** Exported so that it stays loaded. */
export const library = dlopen('libX11.so.6', {
  XOpenDisplay: { arguments: ['ptr'], return: 'ptr' },
  XDefaultRootWindow: { arguments: ['ptr'], return: 'u64' },
  XInternAtom: { arguments: ['ptr', 'str', 'i32'], return: 'u64' },
  XCreateSimpleWindow: {
    arguments: ['ptr', 'u64', 'i32', 'i32', 'u32', 'u32', 'u32', 'u64', 'u64'],
    return: 'u64',
  },
  XChangeProperty: { arguments: ['ptr', 'u64', 'u64', 'u64', 'i32', 'i32', 'ptr', 'i32'], return: 'i32' },
  XSetNormalHints: { arguments: ['ptr', 'u64', 'ptr'], return: 'i32' },
  XMapWindow: { arguments: ['ptr', 'u64'], return: 'i32' },
  XDestroyWindow: { arguments: ['ptr', 'u64'], return: 'i32' },
  XSendEvent: { arguments: ['ptr', 'u64', 'i32', 'i64', 'ptr'], return: 'i32' },
  XSync: { arguments: ['ptr', 'i32'], return: 'i32' },
});
const xlib = library.functions;

export class RealWindows {
  readonly #x: Screen;
  readonly #server: ChildProcess;
  #manager: Running | undefined;
  readonly #display = xlib.XOpenDisplay(null)!;
  readonly #root = xlib.XDefaultRootWindow(this.#display);
  readonly root = Number(this.#root) as Win;
  /** By the names that the test gave them. */
  readonly all = new Map<Win, Win>();
  readonly #places = new Map<Win, readonly [number, number]>();
  #round = 0;
  /** When the last Alt+Tab ended. */
  #released = 0;
  /** The window manager ended by itself, and nothing can be said of what came after. */
  isOver = true;
  /** What there was to hear of, as the helper of the program hears it. */
  heard: ScreenEvent[] = [];

  private constructor(x: Screen, server: ChildProcess) {
    [this.#x, this.#server] = [x, server];
    this.#acts = { ...ofProgram(x, this.#id), ...this.#ofApps };
  }
  /** One for each process: libX11 has one screen here. `size`: not smaller than that. */
  static async start(size = '1400x1000'): Promise<RealWindows> {
    const server = spawn('Xvfb', ['-r', '-displayfd', '3', '-screen', '0', `${size}x24`, '-nolisten', 'tcp'], {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    });
    const name = await new Promise<string>((done, fail) => {
      server.once('error', fail);
      server.stdio[3]?.once('data', (text: Buffer) => done(`:${text.toString().trim()}`));
    });
    process.env['DISPLAY'] = name;
    const real = new RealWindows(await import('../../src/os/x11.ts'), server);
    // The first key makes all window managers learn the keys again. The server forgets this if it is left alone.
    await run('xdotool', ['mousemove', ...CORNER.map(String), 'key', 'shift']);
    process.once('exit', () => real.#kills());
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => process.exit(1));
    return real;
  }
  /** A new one, without any window and with two desktops. */
  async starts(name: Manager): Promise<void> {
    await this.ends();
    const manager = startManager(name, process.env);
    [this.#manager, this.isOver] = [manager, false];
    manager.process.once('exit', () => (this.isOver ||= this.#manager === manager));
    while (!this.#x.managerName() && !this.isOver) await sleep(20);
    await run('xdotool', ['set_num_desktops', '2']);
    await this.does(['goes', 0]);
    await this.rests();
  }
  async ends(): Promise<void> {
    for (const win of this.all.keys()) await this.does(['closes', win]);
    this.#endsManager();
    // Until then it could still take what is meant for the next one.
    while (this.#x.managerName()) await sleep(5);
  }
  /** What it started ends with it. */
  #endsManager(): void {
    this.#manager?.end();
    [this.#manager, this.isOver] = [undefined, true];
  }
  #kills(): void {
    this.#endsManager();
    this.#server.kill();
  }

  /** One that another program made. A click on it goes to `at`. */
  adds(win: Win, id: Win, [left, top]: readonly [number, number]): void {
    this.all.set(win, id);
    this.#places.set(win, [left - 100, top - 100]);
    this.#x.listen(id);
  }
  async does([name, ...given]: Act): Promise<void> {
    await (this.#acts[name] as (...all: unknown[]) => unknown)(...given);
    this.#x.finish();
  }
  #id = (win: Win): Win => this.all.get(win) ?? NONE;
  readonly #acts: { readonly [Name in keyof Acts]: (...given: Parameters<Acts[Name]>) => unknown };
  readonly #ofApps: { readonly [Name in keyof OfApps]: (...given: Parameters<OfApps[Name]>) => unknown } = {
    opens: (...all) => this.#opens(...all),
    closes: (win) => {
      xlib.XDestroyWindow(this.#display, BigInt(this.#id(win)));
      xlib.XSync(this.#display, 0);
      this.all.delete(win);
      this.#places.delete(win);
    },
    clicks: async (win) => {
      const [id, at] =
        win === NONE ? [NONE, CORNER] : [this.#id(win), this.#places.get(win)!.map((side) => side + 100)];
      await run('xdotool', ['mousemove', ...at.map(String)]);
      // In Openbox one that comes back flies to its place. It never comes if it is hidden after all.
      for (let i = 0; i < 100 && this.#x.under([...this.all.values()]) !== id; i++) await sleep(10);
      await run('xdotool', ['click', '1', 'mousemove', ...CORNER.map(String)]);
    },
    // Some take the keyboard only after a while, and see nothing before that.
    switches: async (times) => {
      // Within a while KWin takes the first Tab for one more of the last time: 60 ms, and more if it is busy. Nobody is that fast.
      await sleep(Math.max(0, this.#released + 200 - Date.now()));
      await run('xdotool', ['keydown', 'alt']);
      await sleep(30);
      for (let i = 0; i < times; i++) {
        await run('xdotool', ['key', 'Tab']);
        await sleep(40);
      }
      await run('xdotool', ['keyup', 'alt']);
      this.#released = Date.now();
    },
    asks: (win) => this.#says(this.#id(win), '_NET_ACTIVE_WINDOW', [1, this.#x.clock()]),
  };
  /** As an app does it. */
  #says(win: Win, type: string, data: readonly number[]): void {
    const event = new BigUint64Array(24);
    const atom = xlib.XInternAtom(this.#display, type, 0);
    event.set([33n, 0n, 0n, this.#display, BigInt(win), atom, 32n, ...data.map(BigInt)]);
    xlib.XSendEvent(this.#display, this.#root, 0, (1n << 19n) | (1n << 20n), event);
    xlib.XSync(this.#display, 0);
  }
  #opens(...[win, app, isQuiet, takesKeys, isUnder]: Parameters<Acts['opens']>): void {
    const free = PLACES.find((one) => ![...this.#places.values()].includes(one)) ?? PLACES[0]!;
    this.#places.set(win, free);
    const [x, y] = free;
    const id = xlib.XCreateSimpleWindow(this.#display, this.#root, x, y, 280, 220, 0, 0n, 0xffffffn);
    this.all.set(win, Number(id) as Win);
    const text = (name: string, value: string): void => {
      const [atom, type, data] = [this.#atom(name), this.#atom('STRING'), Buffer.from(value)];
      xlib.XChangeProperty(this.#display, id, atom, type, 8, 0, data, data.length);
    };
    // Where it is, and that the person said so.
    const hints = new BigUint64Array(12);
    hints[0] = 5n;
    new Int32Array(hints.buffer).set([x, y], 2);
    xlib.XSetNormalHints(this.#display, id, hints);
    text('WM_NAME', `Window ${win} of ${app}`);
    text('WM_CLASS', `app${app}\0App${app}\0`);
    this.#numbers(id, '_NET_WM_PID', 'CARDINAL', [100_000 + app]);
    this.#numbers(id, 'WM_PROTOCOLS', 'ATOM', [Number(this.#atom('WM_DELETE_WINDOW'))]);
    this.#numbers(id, 'WM_HINTS', 'WM_HINTS', [1, takesKeys ? 1 : 0, 0, 0, 0, 0, 0, 0, 0]);
    // The window manager puts nothing around it.
    if (app === BROWSER_APP) this.#numbers(id, '_MOTIF_WM_HINTS', '_MOTIF_WM_HINTS', [2, 0, 0, 0, 0]);
    if (isUnder) this.#numbers(id, '_NET_WM_STATE', 'ATOM', [Number(this.#atom('_NET_WM_STATE_BELOW'))]);
    if (isQuiet) this.#numbers(id, '_NET_WM_USER_TIME', 'CARDINAL', [0]);
    xlib.XSync(this.#display, 0);
    this.#x.listen(Number(id) as Win);
    this.#x.finish();
    xlib.XMapWindow(this.#display, id);
    xlib.XSync(this.#display, 0);
  }
  #atom = (name: string): bigint => xlib.XInternAtom(this.#display, name, 0);
  #numbers(id: bigint, name: string, type: string, values: readonly number[]): void {
    const data = new BigUint64Array(values.map(BigInt));
    xlib.XChangeProperty(this.#display, id, this.#atom(name), this.#atom(type), 32, 0, data, data.length);
  }

  /** What can be seen when the window manager is through with all. */
  async rests(): Promise<View> {
    let last = '';
    for (let same = 0; same < 3;) {
      await this.#answers();
      const now = JSON.stringify(viewOf(this.#x, this.all));
      same = now === last ? same + 1 : 0;
      last = now;
      await sleep(5);
    }
    return JSON.parse(last) as View;
  }
  async #answers(): Promise<void> {
    const round = ++this.#round;
    for (let i = 0; !this.isOver; i++) {
      // One of Openbox's timers can take this out of its turn. Then Openbox sleeps on it until something else happens.
      if (i % 100 === 0) this.#x.askManager(round);
      for (const event of this.#x.events()) {
        if (event.is === 'passed' && event.round === round) return;
        this.heard.push(event);
      }
      await sleep(1);
    }
  }
}
