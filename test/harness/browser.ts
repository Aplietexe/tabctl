// Starts a test browser on Linux, Windows and macOS, with a fresh profile of its own, our extension, one that stands for
// the person's others, and the gate as the program that it starts.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserKind } from '../../src/shared/names.ts';
import { EXTENSION_ID, NATIVE_HOST } from '../../src/shared/extension-id.ts';
import { type Host, startHost } from './channel-test-host.ts';
import { type Display, startDisplay } from './display.ts';
import { comesToFront } from './hands.ts';
import { Outside, type Target, until } from './outside.ts';
import { SLOW } from './patience.ts';
import { note } from './record.ts';
import { pauseProcesses } from './slow.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '../..');

const { LOCALAPPDATA = '', ProgramFiles = '' } = process.env;
const PLACES: Readonly<Record<BrowserKind, Readonly<Record<string, readonly string[]>>>> = {
  chrome: {
    linux: ['/opt/google/chrome/chrome'],
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
    win32: [ProgramFiles, LOCALAPPDATA].map((place) => path.join(place, 'Google/Chrome/Application/chrome.exe')),
  },
  vivaldi: {
    linux: ['/opt/vivaldi/vivaldi'],
    darwin: ['/Applications/Vivaldi.app/Contents/MacOS/Vivaldi'],
    win32: [LOCALAPPDATA, ProgramFiles].map((place) => path.join(place, 'Vivaldi/Application/vivaldi.exe')),
  },
};
function find(kind: BrowserKind): string {
  const places = PLACES[kind][process.platform] ?? [];
  const found = places.find((place) => existsSync(place));
  if (!found) throw Error(`${kind} is not installed here. Looked in: ${places.join(', ')}`);
  return found;
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  await new Promise((done) => server.close(done));
  return typeof address === 'object' && address ? address.port : 0;
}

/** Tells the browser where the program is. On Windows that is one place for all profiles, so the folder comes with it. */
function register(home: string, profile: string): void {
  const windows = process.platform === 'win32';
  const script = path.join(home, windows ? 'host.bat' : 'host.sh');
  const run = `"${process.execPath}" "${path.join(HERE, 'gate.ts')}"`;
  const text = windows
    ? `@echo off\r\n${run} "%TABCTL_HOME%\\gate.json" 2>>"%TABCTL_HOME%\\gate.err"\r\n`
    : `#!/bin/sh\nexec ${run} "$TABCTL_HOME/gate.json" 2>>"$TABCTL_HOME/gate.err"\n`;
  writeFileSync(script, text, { mode: 0o755 });
  const folder = windows ? home : path.join(profile, 'NativeMessagingHosts');
  mkdirSync(folder, { recursive: true });
  const manifest = path.join(folder, `${NATIVE_HOST}.json`);
  const origin = `chrome-extension://${EXTENSION_ID}/`;
  const about = { name: NATIVE_HOST, description: 'tabctl test', path: script, type: 'stdio' };
  writeFileSync(manifest, JSON.stringify({ ...about, allowed_origins: [origin] }));
  if (windows)
    for (const name of ['Google\\Chrome', 'Vivaldi']) {
      const key = `HKCU\\Software\\${name}\\NativeMessagingHosts\\${NATIVE_HOST}`;
      execFileSync('reg', ['add', key, '/ve', '/d', manifest, '/f']);
    }
}

const PREFERENCES = (downloads: string, asks: boolean) => ({
  profile: { name: 'Main' },
  extensions: { ui: { developer_mode: true } },
  download: { default_directory: downloads, prompt_for_download: asks },
  vivaldi: { downloads: { start_automatically: !asks } },
});

export interface Options {
  /** What the person has open. */
  readonly url?: string;
  /** The browser asks the person where to save each download. Vivaldi comes like that. */
  readonly asks?: boolean;
  /** Pages of one site share a process, as they do when a person has many tabs. */
  readonly shares?: boolean;
  /** Where messages are late on purpose: no more than this, in ms. */
  readonly lateAtMost?: number;
  /** An observer to install in the test worker before the browser starts. */
  readonly observe?: string;
}

/** Vivaldi stays when a test ends without closing it, and some of those take all memory. */
const running = new Set<ChildProcess>();
process.once('exit', () => {
  for (const browser of running) browser.kill('SIGKILL');
});

export class TestBrowser {
  readonly kind: BrowserKind;
  /** `TABCTL_HOME` of this browser, with everything that belongs to it. */
  readonly home: string;
  readonly outside: Outside;
  readonly host: Host;
  readonly display: Display;
  readonly extension: string;
  readonly #port: number;
  readonly #url: string;
  readonly #shares: boolean;
  #process: ChildProcess | null = null;

  private constructor(
    kind: BrowserKind,
    home: string,
    host: Host,
    display: Display,
    port: number,
    url: string,
    shares: boolean,
  ) {
    this.kind = kind;
    this.home = home;
    this.host = host;
    this.display = display;
    this.extension = path.join(home, 'extension');
    this.outside = new Outside(port);
    this.#port = port;
    this.#url = url;
    this.#shares = shares;
  }

  static async start(
    kind: BrowserKind,
    { url = 'about:blank', asks = false, shares = false, lateAtMost, observe }: Options = {},
  ): Promise<TestBrowser> {
    const home = mkdtempSync(path.join(process.env['RUNNER_TEMP'] ?? tmpdir(), `tabctl-${kind}-`));
    const profile = path.join(home, 'profile');
    const downloads = path.join(home, 'downloads');
    for (const folder of [path.join(profile, 'Default'), downloads]) mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(profile, 'Default/Preferences'), JSON.stringify(PREFERENCES(downloads, asks)));
    register(home, profile);
    const extension = path.join(home, 'extension');
    const build = [path.join(ROOT, 'scripts/release/build-extension.ts'), extension];
    execFileSync(process.execPath, build, { stdio: ['ignore', 'ignore', 'inherit'] });
    if (observe) {
      const { background } = JSON.parse(readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
      appendFileSync(path.join(extension, background.service_worker), `\n;${observe}\n`);
    }
    const host = await startHost(path.join(home, 'gate.json'), path.join(home, 'gate.log'), lateAtMost);
    const browser = new TestBrowser(kind, home, host, await startDisplay(), await freePort(), url, shares);
    try {
      await browser.launch();
    } catch (error) {
      await browser.stop();
      throw error;
    }
    return browser;
  }

  /** `again`: with the tabs from before, as after a restart of the computer. */
  launch = (again = false): Promise<void> => comesToFront(this.kind, () => this.#launch(again));

  async #launch(again: boolean): Promise<void> {
    const others = path.join(HERE, 'other-extension');
    const args = [
      `--user-data-dir=${path.join(this.home, 'profile')}`,
      `--remote-debugging-port=${this.#port}`,
      '--no-first-run',
      // An old Chrome says over its page that it cannot update, and takes the keyboard for that.
      '--disable-features=OutdatedBuildDetector',
      // as on Windows and macOS
      ...(process.platform === 'linux' ? ['--enable-blink-features=WebBluetooth'] : []),
      '--no-default-browser-check',
      '--window-size=1280,900',
      '--host-resolver-rules=MAP *.test 127.0.0.1',
      // a computer for tests has no camera
      '--use-fake-device-for-media-stream',
      ...(again ? ['--restore-last-session'] : []),
      ...(this.#shares ? ['--process-per-site'] : []),
      // Chrome takes extensions only over a pipe since 137
      ...(this.kind === 'chrome'
        ? // The pipe also makes pages see `navigator.webdriver`, which they do not in the person's browser.
          [
            '--remote-debugging-pipe',
            '--enable-unsafe-extension-debugging',
            '--disable-blink-features=AutomationControlled',
          ]
        : [`--load-extension=${this.extension},${others}`]),
      ...(again ? [] : [this.kind === 'chrome' ? 'about:blank' : this.#url]),
    ];
    const log = openSync(path.join(this.home, 'browser.log'), 'a');
    const env = { ...process.env, ...this.display.env, TABCTL_HOME: this.home, TMPDIR: this.home };
    const started = this.#pid;
    const browser = spawn(find(this.kind), args, { stdio: ['ignore', log, log, 'pipe', 'pipe'], env });
    this.#process = browser;
    running.add(browser);
    browser.once('exit', (code, signal) => {
      running.delete(browser);
      // Windows gives the reason of a crash as such a number.
      const why = signal ?? `0x${(Number(code) >>> 0).toString(16)}`;
      if (this.#process === browser) note('browser', `has ended by itself: ${why}`);
    });
    const { Browser } = await until('the browser answers', () => this.outside.version(), 30_000);
    // Vivaldi updates itself while it runs, and the next start is another version.
    console.log(`${this.kind} on ${Browser}`);
    if (SLOW !== undefined && browser.pid) pauseProcesses(browser.pid, SLOW);
    // Chrome forgets extensions that came over the pipe when it ends. What they had saved stays.
    if (this.kind === 'chrome') for (const folder of [this.extension, others]) await this.#load(folder);
    if (this.kind === 'chrome' && !again) {
      // Only now: while an extension is loaded, Chrome loses what a page is just asking for.
      const front = await this.outside.session(({ type, url }) => type === 'page' && url === 'about:blank');
      await front.send('Page.navigate', { url: this.#url });
      front.close();
    }
    await until('the extension starts the program', () => this.host.pid !== started, 30_000);
  }

  get #pid(): number {
    return this.host.pid;
  }

  #load(folder: string): Promise<void> {
    const [to, from] = [this.#process?.stdio[3], this.#process?.stdio[4]];
    if (!to || !from || !('write' in to) || !('on' in from)) throw Error('Chrome has no pipe.');
    return new Promise((done, fail) => {
      let text = '';
      const read = (piece: Buffer): void => {
        text += piece.toString();
        if (!text.endsWith('\0')) return;
        from.off('data', read);
        const { error } = JSON.parse(text.split('\0')[0] ?? '') as { error?: { message: string } };
        if (error) fail(Error(`Chrome does not load ${folder}: ${error.message}`));
        else done();
      };
      from.on('data', read);
      to.write(`${JSON.stringify({ id: 1, method: 'Extensions.loadUnpacked', params: { path: folder } })}\0`);
    });
  }

  /** Our extension's own script, to do in the browser what a person would. */
  worker = () => this.outside.session(this.#isWorker);
  readonly #isWorker = ({ type, url }: Target) => type === 'service_worker' && url.includes(EXTENSION_ID);

  /** As the browser does it when it needs the memory. */
  async endWorker(): Promise<void> {
    const worker = (await this.outside.targets()).find(this.#isWorker);
    if (worker) await this.outside.close(worker.id);
  }

  /** What a person does once on the extensions page. Without it the extension does not come back after an update. */
  async developerMode(): Promise<boolean> {
    const worker = await this.worker();
    const id = await worker.run("chrome.tabs.create({ url: 'chrome://extensions' }).then((tab) => tab.id)");
    try {
      // In Vivaldi a tab that is connected to before it has its first page stays dead.
      const ready = `chrome.tabs.get(${String(id)}).then(({ status, url }) => status === 'complete' && url !== '')`;
      await until('the page has loaded', async () => (await worker.run(ready)) === true, 20_000);
      const isIt = ({ type, url }: Target) => type === 'page' && /^\w+:\/\/extensions/.test(url);
      const page = await until('the page of extensions', () => this.outside.session(isIt), 2_000);
      const on = await page.run(
        `chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })
          .then(() => chrome.developerPrivate.getProfileConfiguration()).then((now) => now.inDeveloperMode)`,
      );
      page.close();
      return on === true;
    } finally {
      // Also the tab of a try before this one, on a computer that was too slow for it. It has no address until it has its
      // page.
      const those = `all.filter(({ id, url }) => id === ${String(id)} || /^\\w+:\\/\\/extensions/.test(url)).map(({ id }) => id)`;
      await worker.run(`chrome.tabs.query({}).then((all) => chrome.tabs.remove(${those})).then(() => 0)`);
      worker.close();
    }
  }

  /** As the person closes it, or as when the power goes. */
  async quit(how: 'closed' | 'killed' = 'closed'): Promise<void> {
    const process = this.#process;
    this.#process = null;
    if (!process || process.exitCode !== null || process.signalCode !== null) return;
    const ended = new Promise((done) => process.once('exit', done));
    // Asking it to close can itself hang on a browser that has stopped answering.
    const timer = setTimeout(() => process.kill('SIGKILL'), 15_000);
    if (how === 'killed') process.kill('SIGKILL');
    else
      // Vivaldi on Windows can close the connection before it answers. The process tells us how it ended.
      void this.outside.browser().then(
        (browser) => browser.send('Browser.close').catch(() => {}),
        () => process.kill(),
      );
    await ended;
    clearTimeout(timer);
    if (how === 'closed' && process.exitCode !== 0)
      throw Error(`The browser did not close normally (${process.signalCode ?? process.exitCode}).`);
  }

  async stop(): Promise<void> {
    await this.quit().catch(() => {});
    this.host.close();
    this.display.stop();
    if (!process.env['TABCTL_KEEP'])
      rmSync(this.home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  /** What helps when it fails. */
  errors(): string {
    return (
      ['gate.err', 'browser.log']
        .map((name) => path.join(this.home, name))
        .filter((file) => existsSync(file))
        .flatMap((file) => readFileSync(file, 'utf8').split('\n').slice(-200))
        // the browser's own troubles on a machine without a desktop, and those of Vivaldi's interface
        .filter((line) => line && !/dbus|ERROR:CONSOLE|^ +at |gcm|gpu|vaapi/i.test(line))
        .slice(-20)
        .join('\n')
    );
  }
}
