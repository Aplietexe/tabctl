// The browser of whoever runs this: in its usual folder, and started with nothing on its command line. So nothing can look
// into it, but its program, its extension and its restarts are those of a person.
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { find } from '../../end-to-end/support/browser.ts';
import type { Kind } from '../../end-to-end/support/browser.ts';
import { attach, Cdp } from '../../end-to-end/support/cdp.ts';
import { reason, until } from '../../end-to-end/support/wait.ts';
import { run } from '../person.ts';
import { chooseFolder } from './folder.ts';
import { processes } from './traces.ts';

const FOLDERS: Readonly<Record<string, Readonly<Record<Kind, string>>>> = {
  linux: { chrome: '.config/google-chrome', vivaldi: '.config/vivaldi' },
  darwin: { chrome: 'Library/Application Support/Google/Chrome', vivaldi: 'Library/Application Support/Vivaldi' },
  win32: { chrome: 'AppData\\Local\\Google\\Chrome\\User Data', vivaldi: 'AppData\\Local\\Vivaldi\\User Data' },
};
/** On Linux it runs under the name of the script that started it. */
const STARTERS: Readonly<Record<Kind, readonly string[]>> = {
  chrome: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'],
  vivaldi: ['/usr/bin/vivaldi', '/usr/bin/vivaldi-stable'],
};
/** In a browser's folder that a check like this one made. Any other is somebody's. */
const OURS = 'made by test-system-installed';

/** Of the whole screen, for whoever reads why this failed: another window can have been in the way. */
async function picture(name: string): Promise<void> {
  if (process.platform !== 'darwin') return;
  const folder = path.join(import.meta.dirname, '../../../test-results');
  mkdirSync(folder, { recursive: true });
  await run('/usr/sbin/screencapture', ['-x', path.join(folder, `${name}.png`)]).catch(() => {});
}

export class PersonsBrowser {
  readonly kind: Kind;
  readonly folder: string;
  readonly #env: NodeJS.ProcessEnv;

  constructor(kind: Kind, env: NodeJS.ProcessEnv) {
    this.kind = kind;
    this.#env = env;
    this.folder = path.join(homedir(), FOLDERS[process.platform]?.[kind] ?? '');
  }

  /** A browser that the person has used before, and in which they have switched off its questions. */
  async makeNew(): Promise<void> {
    if (existsSync(path.join(this.folder, 'Default')) && !existsSync(path.join(this.folder, OURS)))
      throw new Error(`${this.folder} is somebody's browser. This runs only where there was none`);
    // A check that was stopped can have left either of them, and its program holds our files.
    for (const one of [this, new PersonsBrowser(this.kind === 'chrome' ? 'vivaldi' : 'chrome', this.#env)])
      if (existsSync(path.join(one.folder, OURS)) && (await one.main()) !== undefined) await one.kill();
    rmSync(this.folder, { recursive: true, force: true, maxRetries: 10 });
    const profile = path.join(this.folder, 'Default');
    mkdirSync(profile, { recursive: true });
    writeFileSync(path.join(this.folder, OURS), '');
    writeFileSync(path.join(this.folder, 'First Run'), '');
    const vivaldi = { downloads: { start_automatically: true } };
    writeFileSync(path.join(profile, 'Preferences'), JSON.stringify({ vivaldi }));
  }

  /** A click on its icon, or on a link while it runs. */
  open(...pages: readonly string[]): void {
    const child = spawn(find(this.kind), pages, { env: this.#env, detached: true, stdio: 'ignore' });
    child.unref();
  }

  /** The process that all others of the browser belong to. */
  async main(): Promise<number | undefined> {
    const names = [find(this.kind), ...STARTERS[this.kind]];
    const isMain = (text: string) =>
      !text.includes('--type=') && names.some((name) => text === name || /^"? |^"$/.test(text.split(name, 2)[1] ?? ''));
    return (await processes()).find(({ text }) => isMain(text))?.pid;
  }

  /**
   * It writes its open pages down a few seconds later, and after a sign-out only those come back. On Windows nobody else can
   * read that, and only waiting is left.
   */
  async remembers(address: string): Promise<void> {
    if (process.platform === 'win32') return sleep(10_000);
    const folder = path.join(this.folder, 'Default', 'Sessions');
    const has = (name: string) => readFileSync(path.join(folder, name), 'latin1').includes(address);
    await until(`${address} to be written down`, () => readdirSync(folder).some(has), 20_000);
  }

  /** The person signs out. */
  close = (): Promise<void> => this.#end((pid) => (process.platform === 'win32' ? signOut(pid) : process.kill(pid)));
  kill = (): Promise<void> => this.#end((pid) => process.kill(pid, 'SIGKILL'));

  async #end(how: (pid: number) => unknown): Promise<void> {
    const pid = await this.main();
    if (pid === undefined) throw new Error('the browser does not run');
    await how(pid);
    await until('the browser to end', async () => (await this.main()) !== pid, 20_000);
  }

  /**
   * What the person does once: developer mode, "Load unpacked", the folder. Extensions that are loaded in any other way are
   * gone after a restart. The browser runs with its real folder under another name, because it takes no debugger
   * on the usual one.
   */
  async load(extension: string): Promise<void> {
    const elsewhere = mkdtempSync(path.join(tmpdir(), 'tabctl-browser-'));
    const [folder, env] = this.#otherName(elsewhere);
    const args = [
      `--user-data-dir=${folder}`,
      '--remote-debugging-port=0',
      // On Windows it signs its settings with a key that is another one here, and at the next start throws them away.
      '--disable-features=EncryptedPrefHashing',
      // Vivaldi would show a tour first.
      '--no-first-run',
      'about:blank',
    ];
    const told = path.join(this.folder, 'DevToolsActivePort');
    rmSync(told, { force: true });
    spawn(find(this.kind), args, { env: { ...this.#env, ...env }, detached: true, stdio: 'ignore' }).unref();
    const lines = await until(
      'the browser to start',
      () => existsSync(told) && readFileSync(told, 'utf8').split('\n'),
      60_000,
    );
    const cdp = await Cdp.open(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
    // The tab in front. Vivaldi does not show others, and then they do not answer.
    const isFirst = ({ type, url }: { type: string; url: string }) => type === 'page' && url === 'about:blank';
    const pages = async () => (await cdp.send('Target.getTargets')).targetInfos;
    const first = await until('its page', async () => (await pages()).find(isFirst)?.targetId, 60_000);
    const page = await attach(cdp, first);
    const show = async (address: string, ready: string): Promise<void> => {
      await page.send('Page.navigate', { url: address });
      const there = `typeof ${ready} === 'object' && document.readyState === 'complete' && !document.hidden`;
      await until(`${address} to load`, () => page.evaluate(there), 20_000);
    };
    // Vivaldi brings the windows of the last time back by itself.
    if (this.kind === 'chrome') {
      await show('chrome://settings', 'chrome.settingsPrivate');
      await page.evaluate(`chrome.settingsPrivate.setPref('session.restore_on_startup', 1)`);
    }
    await show('chrome://extensions', 'chrome.developerPrivate');
    await page.evaluate('chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })');
    if (this.kind === 'vivaldi') await drawn(cdp);
    // On a slow computer the window for choosing can come after the keys that are meant for it.
    let error: unknown;
    for (let tries = 0; tries < 3; tries++) {
      const loading = page
        .evaluate('chrome.developerPrivate.loadUnpacked({ failQuietly: true }).then((error) => error ?? "")', {
          click: true,
          within: 90_000,
        })
        .catch((failed: unknown) => failed);
      do await chooseFolder(this.kind, extension, this.#env);
      while ((await Promise.race([loading, sleep(15_000, 'waits')])) === 'waits');
      error = await loading;
      if (error === '') break;
      await picture(`${this.kind}-choosing-a-folder-${tries}`);
    }
    cdp.close();
    if (error !== '') throw new Error(`the browser did not load it: ${reason(error)}`);
  }

  #otherName(elsewhere: string): readonly [string, NodeJS.ProcessEnv] {
    if (process.platform === 'win32') {
      const link = path.join(elsewhere, 'data');
      symlinkSync(this.folder, link, 'junction');
      return [link, {}];
    }
    // The others see through links, but can be told that the usual folder is another one.
    if (process.platform === 'darwin') return [this.folder, { CFFIXED_USER_HOME: elsewhere }];
    return [this.folder, { CHROME_CONFIG_HOME: elsewhere, XDG_CONFIG_HOME: elsewhere }];
  }
}

/**
 * As Windows does it: every window gets WM_QUERYENDSESSION and then WM_ENDSESSION, and what still runs is ended. Chrome ends
 * by itself, Vivaldi takes no notice.
 */
async function signOut(pid: number): Promise<void> {
  const script = `
    $user = Add-Type -PassThru -Name User -Namespace Win32 -MemberDefinition @'
      [DllImport("user32.dll")] public static extern IntPtr SendMessageTimeout(
        IntPtr window, uint message, IntPtr wide, IntPtr low, uint flags, uint milliseconds, out IntPtr answer);
'@
    $window = (Get-Process -Id ${pid}).MainWindowHandle; $answer = [IntPtr]::Zero
    foreach ($message in 0x11, 0x16) {
      $user::SendMessageTimeout($window, $message, [IntPtr]1, [IntPtr]::Zero, 0, 10000, [ref]$answer) | Out-Null
    }
    Wait-Process -Id ${pid} -Timeout 5 -ErrorAction SilentlyContinue
    Stop-Process -Id ${pid} -Force -ErrorAction SilentlyContinue`;
  await run('powershell.exe', ['-NoProfile', '-Command', script]);
}

/** Vivaldi is a page too. It dies when it should open the window for choosing before it has drawn the tab for which that is. */
async function drawn(cdp: Cdp): Promise<void> {
  await until("Vivaldi's own window", async () => {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const window = targetInfos.find(({ url }) => url.endsWith('/window.html'));
    if (!window) return false;
    const page = await attach(cdp, window.targetId);
    const seen = await page.evaluate(
      `[...document.querySelectorAll('.tab.active')].some((tab) => tab.innerText.trim())`,
    );
    await page.leave();
    return seen;
  });
}
