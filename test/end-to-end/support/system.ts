// The system as a judge: a screen of our own with real keys and clicks, which window is in front, and files.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync, statSync, type Dirent } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { noteFront } from '../../harness/display.ts';
import { manages, type Running } from '../../harness/managers.ts';
import { until } from './wait.ts';

const run = promisify(execFile);

/** On Linux every set has a screen of its own, so that several can type and click at once. */
export class Display {
  readonly name: string;
  readonly focus: { window: number; at: number }[] = [];
  readonly #manager: Running;
  readonly #programs: ChildProcess[];

  private constructor(name: string, manager: Running, server: ChildProcess) {
    [this.name, this.#manager, this.#programs] = [name, manager, [server]];
  }

  static async start(): Promise<Display> {
    const server = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1400x1000x24', '-nolisten', 'tcp'], {
      stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    });
    const name = await new Promise<string>((ok, no) => {
      server.once('error', no);
      server.stdio[3]?.once('data', (d: Buffer) => ok(`:${d.toString().trim()}`));
    });
    const env = { ...process.env, DISPLAY: name };
    const display = new Display(name, await manages(env), server);
    noteFront(env, (window) => display.focus.push({ window, at: Date.now() }));
    return display;
  }

  async xdotool(...args: string[]): Promise<string> {
    const { stdout } = await run('xdotool', args, { env: { ...process.env, DISPLAY: this.name } });
    return stdout.trim();
  }

  /** What was on the screen, to look at after a failure. */
  async picture(file: string): Promise<void> {
    await run('ffmpeg', ['-y', '-f', 'x11grab', '-i', this.name, '-frames:v', '1', file]).catch(() => undefined);
  }

  /** The number and the title of the window in front, or nothing. */
  async inFront(): Promise<string> {
    return this.xdotool('getactivewindow', 'getwindowname').catch(() => '');
  }

  async click(x: number, y: number): Promise<void> {
    await this.xdotool('mousemove', String(Math.round(x)), String(Math.round(y)), 'click', '1');
  }

  /** Real key presses, one every `gap` milliseconds, until the end or until `stop`, which gives what was pressed. */
  type(text: string, gap: number): { done: Promise<void>; stop: () => Promise<string> } {
    let [pressed, going] = ['', true];
    // In short pieces: ended in the middle of a press, the key would stay down and repeat.
    const all = (async () => {
      for (; going && pressed.length < text.length; pressed += text.slice(pressed.length, pressed.length + 20))
        await this.xdotool('type', '--delay', String(gap), text.slice(pressed.length, pressed.length + 20));
    })();
    return {
      done: all,
      stop: async () => {
        going = false;
        await all;
        return pressed;
      },
    };
  }

  /** A window of another program, and the letters that actually reached it. */
  async otherApp() {
    const p = spawn(
      'xev',
      ['-1', '-name', 'Another app', '-geometry', '500x300+100+100', '-event', 'keyboard', '-event', 'structure'],
      {
        env: { ...process.env, DISPLAY: this.name },
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    this.#programs.unshift(p);
    let typed = '';
    let mapped: string | undefined;
    createInterface({ input: p.stdout }).on('line', (line) => {
      const window = /^MapNotify .*?window (0x[\da-f]+)/.exec(line)?.[1];
      if (window) mapped = String(Number(window));
      typed += /^KeyPress .*keysym 0x[\da-f]+, ([a-z])\)/.exec(line)?.[1] ?? '';
    });
    const id = await until('the other app to appear', () => mapped);
    await this.xdotool('windowactivate', '--sync', id);
    return { id, typed: () => typed, [Symbol.dispose]: () => p.kill() };
  }

  /** From now on, each time that anybody asks the window manager to put a window in front, or under another. */
  requests(): readonly string[] {
    const env = { ...process.env, DISPLAY: this.name };
    const spy = spawn('xev', ['-root', '-1', '-event', 'substructure'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
    this.#programs.unshift(spy);
    const all: string[] = [];
    createInterface({ input: spy.stdout }).on('line', (line) => {
      if (/_NET_ACTIVE_WINDOW|^ConfigureRequest/.test(line)) all.push(line);
    });
    return all;
  }

  stop(): void {
    this.#manager.end();
    for (const p of this.#programs) p.kill('SIGKILL');
  }
}

/** Nothing listens there. */
export async function freePort(): Promise<number> {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const at = server.address();
  server.close();
  await once(server, 'close');
  return typeof at === 'object' && at ? at.port : 0;
}

/** A folder that goes away while this looks has none: an update moves what it has unpacked. */
export function allFiles(folder: string): string[] {
  let inside: Dirent[];
  try {
    inside = readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  return inside.flatMap((one) => {
    const at = path.join(folder, one.name);
    return one.isDirectory() ? allFiles(at) : one.isFile() ? [at] : [];
  });
}

export const size = (file: string): number => statSync(file, { throwIfNoEntry: false })?.size ?? -1;
/**
 * What `find` finds in the files of a folder. The program writes a new file beside the old one and gives it its name. If
 * one goes while they are read, all are read again, so that nothing in it is missed.
 */
export function inFiles<T>(folder: string, find: (text: string, file: string) => readonly T[]): readonly T[] {
  for (;;)
    try {
      return allFiles(folder).flatMap((file) => find(readFileSync(file, 'latin1'), file));
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
}
export const filesWith = (folder: string, has: (text: string, file: string) => boolean): readonly string[] =>
  inFiles(folder, (text, file) => (has(text, file) ? [file] : []));

/** Empty for a file that is not there any more: the program writes a new one beside the old one and gives it its name. */
export function textIn(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

export async function sha256(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const part of createReadStream(file)) hash.update(part);
  return hash.digest('hex');
}

export const hashOf = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

/** Without what belongs to the person or to the agent that runs these tests. */
export function plainEnv(): Record<string, string> {
  const keep = ['PATH', 'LANG', 'DISPLAY', 'XAUTHORITY', 'SystemRoot', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA'];
  return Object.fromEntries(keep.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));
}
