// Starts a real Chrome or Vivaldi with a profile made for one set, and ends it, politely or not.
import { spawn, type ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Writable } from 'node:stream';
import { Cdp } from './cdp.ts';
import { SLOW } from '../../harness/patience.ts';
import { pauseProcesses } from '../../harness/slow.ts';
import { sleep, until } from './wait.ts';

export type Kind = 'chrome' | 'vivaldi';

const local = process.env.LOCALAPPDATA ?? '';
const programs = process.env.ProgramFiles ?? '';
const PLACES: Record<Kind, Partial<Record<NodeJS.Platform, string[]>>> = {
  chrome: {
    linux: ['/opt/google/chrome/chrome'],
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    win32: [programs, local].map((p) => path.join(p, 'Google\\Chrome\\Application\\chrome.exe')),
  },
  vivaldi: {
    linux: ['/opt/vivaldi/vivaldi'],
    darwin: ['/Applications/Vivaldi.app/Contents/MacOS/Vivaldi'],
    win32: [local, programs].map((p) => path.join(p, 'Vivaldi\\Application\\vivaldi.exe')),
  },
};

export function find(kind: Kind): string {
  const places = PLACES[kind][process.platform] ?? [];
  const found = process.env.BROWSER_PATH ?? places.find((p) => existsSync(p));
  if (!found) throw new Error(`${kind} is not installed here. Looked in: ${places.join(', ')}`);
  return found;
}

export interface Settings {
  readonly kind: Kind;
  /** The browser's own folder. Kept between two starts of one set. */
  readonly folder: string;
  readonly profileName: string;
  readonly downloads: string;
  readonly extensions: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly args: readonly string[];
  readonly preferences?: object;
}

/** What a person has set: developer mode, no question for each download, and the windows come back after a restart. */
function firstTime(s: Settings): void {
  const profile = path.join(s.folder, 'Default');
  mkdirSync(profile, { recursive: true });
  mkdirSync(s.downloads, { recursive: true });
  const preferences = {
    profile: { name: s.profileName },
    extensions: { ui: { developer_mode: true } },
    session: { restore_on_startup: 1 },
    download: { default_directory: s.downloads, prompt_for_download: false },
    vivaldi: { downloads: { start_automatically: true } },
    ...s.preferences,
  };
  writeFileSync(path.join(profile, 'Preferences'), JSON.stringify(preferences));
  const names = { profile: { info_cache: { Default: { name: s.profileName, is_using_default_name: false } } } };
  writeFileSync(path.join(s.folder, 'Local State'), JSON.stringify(names));
}

/**
 * After a crash Chrome asks the person before it brings the windows back. It knows of the crash only if it had run for some
 * ten seconds, until it wrote its settings down. This is the person's yes.
 */
function restoresAfterCrash(s: Settings): void {
  const file = path.join(s.folder, 'Default', 'Preferences');
  const all = JSON.parse(readFileSync(file, 'utf8')) as { profile?: object };
  writeFileSync(file, JSON.stringify({ ...all, profile: { ...all.profile, exit_type: 'Normal' } }));
}

export class Browser {
  readonly settings: Settings;
  readonly process: ChildProcess;
  readonly cdp: Cdp;
  readonly address: string;

  private constructor(settings: Settings, child: ChildProcess, cdp: Cdp, address: string) {
    this.settings = settings;
    this.process = child;
    this.cdp = cdp;
    this.address = address;
  }

  /** `address`: the page the person starts with. Without one, the windows of the last time come back. */
  static async start(s: Settings, address?: string): Promise<Browser> {
    if (!existsSync(path.join(s.folder, 'Default', 'Preferences'))) firstTime(s);
    if (!address) restoresAfterCrash(s);
    const told = path.join(s.folder, 'DevToolsActivePort');
    rmSync(told, { force: true });
    const args = [
      `--user-data-dir=${s.folder}`,
      '--remote-debugging-port=0',
      '--no-first-run',
      // An old Chrome says over its page that it cannot update, and takes the keyboard for that.
      '--disable-features=OutdatedBuildDetector',
      '--no-default-browser-check',
      '--password-store=basic',
      '--window-size=1280,900',
      ...s.args,
    ];
    // Chrome takes an extension from outside only through a pipe. Vivaldi still takes a folder.
    if (s.kind === 'chrome') args.push('--remote-debugging-pipe', '--enable-unsafe-extension-debugging');
    else args.push(`--load-extension=${s.extensions.join(',')}`);
    args.push(...(address ? [address] : ['--restore-last-session']));
    const log = openSync(path.join(s.folder, 'output.log'), 'a');
    const pipes = s.kind === 'chrome' ? (['pipe', 'pipe'] as const) : [];
    const child = spawn(find(s.kind), args, { env: s.env, stdio: ['ignore', log, log, ...pipes], detached: true });
    closeSync(log);
    const [port, route] = await until('the browser to start', () => existsSync(told) && twoLines(told));
    const cdp = await Cdp.open(`ws://127.0.0.1:${port}${route}`);
    if (s.kind === 'chrome') await loadExtensions(child, s.extensions);
    if (SLOW !== undefined && child.pid) pauseProcesses(child.pid, SLOW);
    return new Browser(s, child, cdp, `http://127.0.0.1:${port}`);
  }

  get running(): boolean {
    return this.process.exitCode === null && this.process.signalCode === null;
  }

  async #gone(): Promise<void> {
    await until('the browser to end', () => !this.running);
  }

  /** As with the window's cross. */
  async end(): Promise<void> {
    if (!this.running) return;
    this.cdp.send('Browser.close').catch(() => undefined);
    await this.#gone().catch(() => this.kill());
    this.cdp.close();
  }

  /** As in a crash or a power cut. */
  async kill(): Promise<void> {
    const { pid } = this.process;
    if (pid && this.running) {
      if (process.platform === 'win32') this.process.kill('SIGKILL');
      else process.kill(pid, 'SIGKILL');
    }
    await this.#gone();
    // Its helpers notice a moment later, and until then they hold the profile's files.
    await sleep(500);
  }
}

function twoLines(file: string): [string, string] | false {
  const [port, route] = readFileSync(file, 'utf8').split('\n');
  return port && route ? [port, route] : false;
}

async function loadExtensions(child: ChildProcess, folders: readonly string[]): Promise<void> {
  // The pipe is the fourth and fifth file of the process; the types only know the first three.
  const give = child.stdio[3] as Writable;
  const take = child.stdio[4];
  let text = '';
  const answers = new Map<number, string>();
  take?.on('data', (d: Buffer) => {
    text += d.toString();
    for (let end = text.indexOf('\0'); end >= 0; end = text.indexOf('\0')) {
      const line = text.slice(0, end);
      text = text.slice(end + 1);
      const id = /^\{"id":(\d+)/.exec(line)?.[1];
      if (id) answers.set(Number(id), line);
    }
  });
  let n = 0;
  for (const folder of folders) {
    await until(`the extension in ${folder}`, async () => {
      const id = ++n;
      give.write(`${JSON.stringify({ id, method: 'Extensions.loadUnpacked', params: { path: folder } })}\0`);
      const answer = await until('an answer', () => answers.get(id));
      if (/"error"/.test(answer)) throw new Error(answer);
      return true;
    });
  }
}
