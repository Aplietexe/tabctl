// One machine of the test: a user of this computer whose home is a disk of its own, with tabctl installed and a real browser.
// The test sees what the person sees, and through a second connection what the browser says.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, globSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { EXTENSION_ID } from '../../../src/shared/extension-id.ts';
import type { BrowserKind } from '../../../src/shared/names.ts';
import { developerMode } from '../../end-to-end/support/bench.ts';
import { Cdp } from '../../end-to-end/support/cdp.ts';
import { until } from '../../end-to-end/support/wait.ts';
import { Witness } from '../../end-to-end/support/witness.ts';
import { attach, COPY, detach } from '../disks.ts';
import { run, sudo } from '../person.ts';
import type { Ran } from '../person.ts';
import { fileName } from './halt.ts';
import type { Place } from './cuts.ts';

export interface World {
  readonly kind: BrowserKind;
  /** Copies of disks are free in here. */
  readonly store: string;
  /** The files with which the test stops tabctl. */
  readonly halts: string;
  /** This repository, where every user can read it. */
  readonly repository: string;
}
interface Program {
  readonly pid: number;
  readonly version: string;
}

/** What runs as a browser, by the name of the process. */
const BROWSER: Readonly<Record<BrowserKind, string>> = { chrome: 'chrome', vivaldi: 'vivaldi-bin' };

export class Machine {
  readonly name: 'near' | 'far';
  readonly user: string;
  readonly home: string;
  readonly #world: World;
  #witness: Witness | undefined;
  #cdp: Cdp | undefined;

  constructor(name: 'near' | 'far', user: string, world: World) {
    this.name = name;
    this.user = user;
    this.home = `/home/${user}`;
    this.#world = world;
  }

  get disk(): string {
    return path.join(this.#world.store, `${this.user}.img`);
  }
  /** Tabs as the browser knows them, asked past tabctl. */
  get witness(): Witness {
    if (!this.#witness) throw Error(`${this.name} has no browser`);
    return this.#witness;
  }

  /** A script in the person's own shell. */
  does(script: string): Promise<Ran> {
    return run('sudo', ['-n', '-u', this.user, '-H', 'env', '-C', this.home, 'bash', '-l', '-s'], script);
  }
  async read(file: string): Promise<string> {
    const { text, code } = await run('sudo', ['-n', 'cat', path.join(this.home, '.tabctl', file)]);
    return code ? '' : text;
  }
  /** The start of a command line. */
  as(...command: readonly string[]): readonly string[] {
    return ['-n', '-u', this.user, '-H', 'env', '-C', this.home, ...command];
  }

  /** Without an address, the tabs of the last time come back. */
  async startBrowser(address?: string): Promise<void> {
    const { kind, repository } = this.#world;
    const main = path.join(repository, 'test/system/updates/start-browser.ts');
    const command = this.as(`${this.home}/.tabctl/node/node`, main, kind, ...(address ? [address] : []));
    const browser = spawn('sudo', command, { cwd: '/', stdio: ['ignore', 'pipe', 'pipe'] });
    let trouble = '';
    browser.stderr.on('data', (text: Buffer) => (trouble += text.toString()));
    const [said] = (await Promise.race([
      once(browser.stdout, 'data'),
      once(browser, 'exit').then(() => {
        throw Error(`the browser of ${this.user} did not start: ${trouble.slice(-600)}`);
      }),
    ])) as [Buffer];
    this.#cdp = await Cdp.open(said.toString().trim());
    this.#witness = await Witness.start(this.#cdp);
    await developerMode(this.#cdp, this.#witness);
    await until(`the program of ${this.user}`, async () => (await this.programs()).length, 30_000, 100);
  }

  /** The folder with the code of the extension that the browser runs, which need not be the one on disk. */
  async runningExtension(): Promise<string> {
    const { targetInfos } = (await this.#cdp?.send('Target.getTargets')) ?? { targetInfos: [] };
    const own = targetInfos.find(({ type, url }) => type === 'service_worker' && url.includes(EXTENSION_ID));
    return own ? (new URL(own.url).pathname.split('/')[1] ?? '') : '';
  }

  /** Those that run. */
  async programs(): Promise<readonly Program[]> {
    const each = `for file in ${this.home}/.tabctl/run/*.json; do cat "$file" && echo; done`;
    const { text } = await run('sudo', ['-n', 'bash', '-c', each]);
    const all = text
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line) as Program);
    return all.filter(({ pid }) => existsSync(`/proc/${pid}`));
  }

  async endBrowser(): Promise<void> {
    await this.#cdp?.send('Browser.close').catch(() => {});
    await this.#noBrowser();
  }
  async killBrowser(): Promise<void> {
    await run('sudo', ['-n', 'pkill', '-KILL', '-u', this.user, '-x', BROWSER[this.#world.kind]]);
    await this.#noBrowser();
  }
  async #noBrowser(): Promise<void> {
    await until(
      `the browser of ${this.user} to end`,
      async () => (await run('pgrep', ['-u', this.user, '-f', 'start-browser|remote-debugging-port'])).code !== 0,
      20_000,
    );
    this.#cdp?.close();
    this.#witness = undefined;
  }
  async killProgram(): Promise<void> {
    for (const { pid } of await this.programs()) await run('sudo', ['-n', 'kill', '-KILL', String(pid)]);
  }
  async killEverything(): Promise<void> {
    await until(
      `everything of ${this.user} to end`,
      async () => (await run('sudo', ['-n', 'pkill', '-KILL', '-u', this.user])).code !== 0,
      20_000,
    );
    this.#cdp?.close();
    this.#witness = undefined;
  }

  /** `from`: what the computer finds on its disk when it starts. */
  async startWith(from: string): Promise<void> {
    await this.killEverything();
    if ((await run('mountpoint', ['-q', this.home])).code === 0)
      await until(`${this.home} to be free`, () => detach(this.home).then(() => true), 40_000);
    await sudo('mv', '-f', from, this.disk);
    await attach(this.disk, this.home);
  }
  /** What is on the disk at this moment, which is less than what programs wrote. */
  async copyOfDisk(as: string): Promise<string> {
    const copy = path.join(this.#world.store, `${this.user}.${as}.img`);
    await sudo(...COPY, this.disk, copy);
    return copy;
  }
  async powerCut(): Promise<void> {
    await this.startWith(await this.copyOfDisk('cut'));
  }

  // --- stopping it

  #file(place: string, what: string): string {
    return path.join(this.#world.halts, fileName(this.user, place, what));
  }
  forgetHalts(): void {
    for (const file of globSync(this.#file('*', '*'))) rmSync(file);
  }
  /** Stops the first process of this machine that gets there. */
  stopAt(place: Place): void {
    writeFileSync(this.#file(place, 'halt'), '');
  }
  /** The number of the process that stands there, or nothing if `over` comes first. */
  async standsAt(place: Place, over: () => boolean): Promise<number | undefined> {
    const file = this.#file(place, 'halted');
    await until(`somebody on ${this.name} at "${place}"`, () => existsSync(file) || over(), 90_000, 10);
    return existsSync(file) ? Number(readFileSync(file, 'utf8')) : undefined;
  }
  goOn(place: Place): void {
    writeFileSync(this.#file(place, 'go'), '');
  }
  timesAt(place: Place | 'a script came'): number {
    const file = this.#file(place, 'log');
    return existsSync(file) ? readFileSync(file, 'utf8').split('\n').length - 1 : 0;
  }
}
