// The real Chrome on a screen with a real window manager, doing what test/harness/browser-acts.ts says. An extension of the
// test writes down what it hears.
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { NONE, type Win } from '../../src/core/names.ts';
import { Browser, find } from '../end-to-end/support/browser.ts';
import type { Target } from '../end-to-end/support/cdp.ts';
import { sleep } from '../end-to-end/support/wait.ts';
import { Witness } from '../end-to-end/support/witness.ts';
import {
  type BrowserAct,
  type BrowserActs,
  type BrowserView,
  EVERY_KIND,
  hasMenu,
  type Names,
  namesTabs,
  nextWin,
  records,
  said,
  type SeenWindow,
  told,
  wanted,
} from '../harness/browser-acts.ts';
import type { RealWindows } from '../harness/real-windows.ts';
import { viewOf } from '../harness/window-acts.ts';

const run = promisify(execFile);
type Log = Parameters<typeof said>[0];

/** Nothing new for so long, and it is at rest. The title of a window came up to 200 ms after the page's, and a window 330. */
const REST_MS = 400;
/** And so long at most while a page loads. */
const LOADS_MS = 3_000;
/** Beside the windows of real-windows.ts, none over another. */
export const SCREEN = '3100x1800';
const PLACES = Array.from({ length: 9 }, (_, i) => [1420 + (i % 3) * 560, Math.floor(i / 3) * 590] as const);
const [WIDE, HIGH] = [540, 560];
/** From there the page goes down for at least 100 points more. What the browser asks about the page is at its left. */
const IN_PAGE = [450, 330] as const;

/** Each page is of another site: Chrome stops asking for a site whose questions nobody answers. */
const site = (name: string | number, port: number): string => `http://p${name}.localhost:${port}/page`;
/** Until the page has shown something. One that opened behind has not. */
const SHOWS = 'new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))';
/** With these keys a link opens behind, or in a new window. As the debugger names them, and as they are on a keyboard. */
const KEYS: { readonly [reaction: string]: readonly [number, string] } = { behind: [2, 'ctrl'], beside: [8, 'shift'] };
/** What it does at the next press. */
const REACTIONS = `{
  nothing() {},
  message: () => setTimeout(() => alert(document.title)),
  tab: () => (last = open(another())),
  window: () => (last = open(another(), '', 'width=500,height=400')),
  apart: () => open(another(), '_blank', 'noopener,width=500,height=400'),
  again: () => last?.focus(),
  back: () => opener?.closed === false && open('', new URLSearchParams(location.search).get('by')),
  leaves() {
    // Without it Chrome does not ask, also if the page takes it back while it is asked.
    onbeforeunload = (event) => { event.preventDefault(); setTimeout(() => (onbeforeunload = null)); };
    location.href = another();
  },
  question: () => navigator.geolocation.getCurrentPosition(() => {}),
  menu() {},
  link() {},
  behind() {},
  beside() {},
  fills: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()),
  title: () => (document.title += ' again'),
}`;
/** Chrome drops each press in a page that has shown nothing yet, so there is something on it. */
const page = (n: number): string => `<!doctype html><title>Page ${n}</title>
<style>select, a { position: fixed; inset: 0; width: 100%; height: 100%; opacity: 0.01; display: none }</style>
<p>Page ${n}</p>
<select><option>One<option>Two<option>Three</select><a>Another</a>
<script>
  let [next, opened, last] = ['nothing', 0];
  // A page that this one opens finds it by that.
  name = 'page${n}';
  const another = () => 'http://p${n}-' + ++opened + '.localhost:' + location.port + '/page?by=' + name;
  const does = ${REACTIONS};
  const sets = (reaction) => {
    next = reaction;
    const [list, link] = document.querySelectorAll('select, a');
    list.style.display = reaction === 'menu' ? 'block' : 'none';
    const isLink = ['link', 'behind', 'beside'].includes(reaction);
    link.style.display = isLink ? 'block' : 'none';
    link.target = reaction === 'link' ? '_blank' : '';
    if (isLink) link.href = another();
  };
  // These are done by what is pressed there.
  addEventListener('mousedown', () => { const now = next; if (!['menu', 'link', 'behind', 'beside'].includes(now)) sets('nothing'); does[now](); });
  addEventListener('keydown', ({ key }) => key === 'a' && fetch('/typed/${n}'));
</script>`;

const MANIFEST = {
  manifest_version: 3,
  name: 'Writes down what it hears',
  version: '1',
  permissions: ['tabs', 'debugger', 'webNavigation'],
  host_permissions: ['<all_urls>'],
  background: { service_worker: 'witness.js' },
};
/** Without anybody who asks it something it would go to sleep. */
const WORKER = `const log = (globalThis.log = []);
(${String(records)})(chrome, log);
globalThis.attached = new Set();
chrome.debugger.onDetach.addListener(({ tabId }) => attached.delete(tabId));`;

export class RealBrowser {
  readonly #real: RealWindows;
  readonly #x: typeof import('../../src/os/x11.ts');
  readonly #folder: string;
  readonly #server: Server;
  readonly #browser: Browser;
  readonly #witness: Witness;
  readonly #names: Names = { windows: new Map(), tabs: new Map() };
  /** The numbers of the pages that got a letter. */
  readonly #typed: number[];
  /** Where each of its windows is. */
  readonly #places = new Map<Win, (typeof PLACES)[number]>();
  /** This page asks something, or it will at the next press. */
  #asking: { readonly tab: number; readonly page: Target } | undefined;
  #opened = 0;

  private constructor(
    real: RealWindows,
    x: typeof import('../../src/os/x11.ts'),
    folder: string,
    server: Server,
    browser: Browser,
    witness: Witness,
    typed: number[],
  ) {
    [this.#real, this.#x, this.#folder, this.#server, this.#browser, this.#witness] = [
      real,
      x,
      folder,
      server,
      browser,
      witness,
    ];
    this.#typed = typed;
  }
  static async start(real: RealWindows): Promise<RealBrowser> {
    const folder = mkdtempSync(path.join(tmpdir(), 'tabctl-real-'));
    const extension = path.join(folder, 'extension');
    mkdirSync(extension);
    writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(MANIFEST));
    writeFileSync(path.join(extension, 'witness.js'), WORKER);
    let served = 0;
    const typed: number[] = [];
    const server = createServer(({ url = '' }, answer) => {
      const [, its] = /^\/typed\/(\d+)$/.exec(url) ?? [];
      if (its) typed.push(Number(its));
      answer.setHeader('content-type', 'text/html');
      answer.end(its ? '' : page(++served));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const [left, top] = PLACES[0]!;
    const browser = await Browser.start(
      {
        folder: path.join(folder, 'browser'),
        profileName: 'Main',
        downloads: path.join(folder, 'downloads'),
        extensions: [extension],
        env: process.env,
        args: [`--window-size=${WIDE},${HIGH}`, `--window-position=${left},${top}`],
      },
      site(0, (server.address() as AddressInfo).port),
    );
    const x = await import('../../src/os/x11.ts');
    const one = new RealBrowser(real, x, folder, server, browser, await Witness.start(browser.cdp), typed);
    await one.#knows();
    return one;
  }
  async stop(): Promise<void> {
    await this.#browser.kill().catch(() => {});
    this.#browser.cdp.close();
    this.#server.closeAllConnections();
    this.#server.close();
    for (const win of this.#places.keys()) this.#real.all.delete(win);
    rmSync(this.#folder, { recursive: true, force: true, maxRetries: 5 });
  }

  // ---- numbers

  /** The window that is there from the start, and its tab. */
  async #knows(): Promise<void> {
    await this.rests();
    const [first] = await this.#windows();
    this.#names.windows.set(first!.id, [...this.#places.keys()][0]!);
    this.#names.tabs.set(first!.tabs[0]!.id, 1);
    await this.#ask('(log.length = 0, 1)');
  }
  /** What is new, in the order in which it came. */
  async #namesAll(log: Log): Promise<void> {
    const { all } = this.#real;
    const made = this.#real.heard.flatMap((event) => (event.is === 'made' ? [event.win] : []));
    const wins = made.filter((id) => ['browser', 'pop-up'].includes(this.#x.text(id, 'WM_WINDOW_ROLE')));
    const ids = log.flatMap(([name, id]) => (name === 'new window W' ? [Number(id)] : []));
    for (const [i, id] of wins.toSorted((a, b) => a - b).entries()) {
      const win = nextWin(all, this.#names);
      const free = PLACES.find((one) => ![...this.#places.values()].includes(one)) ?? PLACES[0]!;
      this.#places.set(win, free);
      const [left, top] = free;
      this.#real.adds(win, id, [left + IN_PAGE[0], top + IN_PAGE[1]]);
      // Those of a private session the extension does not see.
      if (ids[i] !== undefined) this.#names.windows.set(ids[i], win);
      const text = String(id);
      await run('xdotool', [
        'windowsize',
        text,
        String(WIDE),
        String(HIGH),
        'windowmove',
        text,
        String(left),
        String(top),
      ]);
    }
    namesTabs(log, this.#names);
    for (const win of this.#places.keys())
      if (!this.#x.isManaged(all.get(win)!)) {
        all.delete(win);
        this.#places.delete(win);
      }
  }
  #ask = (expression: string): Promise<unknown> => this.#witness.browser(expression);
  #windows = async (): Promise<readonly SeenWindow[]> =>
    (await this.#ask(
      `chrome.windows.getAll({ populate: true, windowTypes: ${JSON.stringify(EVERY_KIND)} })`,
    )) as readonly SeenWindow[];
  #windowId = (win: Win): number => [...this.#names.windows].find(([, one]) => one === win)![0];
  #tabId = (tab: number): number => [...this.#names.tabs].find(([, one]) => one === tab)![0];

  // ---- what is done

  async does([name, ...given]: BrowserAct): Promise<void> {
    await (this.acts[name] as (...all: unknown[]) => unknown)(...given);
  }
  get #address(): string {
    return site(`-${++this.#opened}`, (this.#server.address() as AddressInfo).port);
  }
  #runs = (...args: string[]): Promise<unknown> =>
    run(find(), [`--user-data-dir=${this.#browser.settings.folder}`, ...args]);
  /** A page that asks something stands still. */
  async #sets(tab: number, reaction: string): Promise<void> {
    if (tab === this.#asking?.tab) return;
    const page = await this.#witness.into(this.#tabId(tab));
    await page.evaluate(`sets(${JSON.stringify(reaction)})`);
    if (['message', 'leaves'].includes(reaction)) await this.#canAnswer(tab, page);
    else await page.leave();
  }
  /** From before it asks. */
  async #canAnswer(tab: number, page: Target): Promise<void> {
    await page.send('Page.enable');
    this.#asking = { tab, page };
  }
  /** By the extension. While a page asks something, some of that ends only with the answer. */
  #calls = (call: string): Promise<unknown> =>
    this.#ask(this.#asking ? `(void ${call}.catch(() => {}), 1)` : `${call}.then(() => 1)`);
  /** Through the debugger, one after the other. Nobody waits for the answers: a page that asks something gives none. */
  #inputs(tab: number, method: string, all: readonly object[]): Promise<unknown> {
    const id = this.#tabId(tab);
    return this.#ask(`(async () => {
      const target = { tabId: ${id} };
      const sends = (method, params) => chrome.debugger.sendCommand(target, method, params);
      if (!attached.has(${id})) {
        await chrome.debugger.attach(target, '1.3');
        attached.add(${id});
        await sends('Emulation.setFocusEmulationEnabled', { enabled: true });
        await sends('Page.enable');
        await sends('Runtime.evaluate', { expression: ${JSON.stringify(SHOWS)}, awaitPromise: true });
      }
      const goesOn = async () => { for (const one of ${JSON.stringify(all)}) await sends(${JSON.stringify(method)}, one); };
      void goesOn().catch(() => {});
      return 1;
    })()`);
  }
  readonly acts: { readonly [Name in keyof BrowserActs]: (...given: Parameters<BrowserActs[Name]>) => unknown } = {
    opensWindow: (type, isBehind, isSecret) =>
      isSecret
        ? this.#runs('--incognito', '--new-window', this.#address)
        : this.#calls(
            `chrome.windows.create(${JSON.stringify({ url: this.#address, type, focused: !isBehind, width: WIDE, height: HIGH })})`,
          ),
    opensLink: () => this.#runs(this.#address),
    addsTab: (win, isBehind) =>
      this.#calls(
        `chrome.tabs.create(${JSON.stringify({ url: this.#address, windowId: this.#windowId(win), active: !isBehind })})`,
      ),
    showsTab: (tab) => this.#calls(`chrome.tabs.update(${this.#tabId(tab)}, { active: true })`),
    closesTab: (tab) => this.#calls(`chrome.tabs.remove(${this.#tabId(tab)})`),
    movesTab: (tab, win) =>
      this.#calls(`chrome.tabs.move(${this.#tabId(tab)}, { windowId: ${this.#windowId(win)}, index: -1 })`),
    partsTab: (tab, isBehind) =>
      this.#calls(
        `chrome.windows.create(${JSON.stringify({ tabId: this.#tabId(tab), focused: !isBehind, width: WIDE, height: HIGH })})`,
      ),
    brings: (win) => this.#calls(`chrome.windows.update(${this.#windowId(win)}, { focused: true })`),
    closesWindow: (win) => this.#calls(`chrome.windows.remove(${this.#windowId(win)})`),
    flashes: (win, isOn) => this.#calls(`chrome.windows.update(${this.#windowId(win)}, { drawAttention: ${isOn} })`),
    presses: async (tab, reaction) => {
      await this.#sets(tab, reaction);
      const [modifiers = 0] = KEYS[reaction] ?? [];
      const how = { x: 200, y: 200, button: 'left', clickCount: 1, modifiers };
      await this.#inputs(tab, 'Input.dispatchMouseEvent', [
        { type: 'mousePressed', ...how },
        { type: 'mouseReleased', ...how },
      ]);
    },
    goesOut: async (tab) => {
      await this.#sets(tab, 'nothing');
      const how = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 };
      await this.#inputs(tab, 'Input.dispatchKeyEvent', [
        { type: 'rawKeyDown', ...how },
        { type: 'keyUp', ...how },
      ]);
    },
    clicksPage: async (win, reaction) => {
      const front = (await this.#windows()).find(({ id }) => this.#names.windows.get(id) === win);
      const tab = front?.tabs.find(({ active }) => active);
      if (tab) await this.#sets(this.#names.tabs.get(tab.id)!, reaction);
      const keys = (KEYS[reaction]?.slice(1) as string[] | undefined) ?? [];
      for (const key of keys) await run('xdotool', ['keydown', key]);
      await this.#real.does(['clicks', win]);
      for (const key of keys) await run('xdotool', ['keyup', key]);
    },
    types: () => run('xdotool', ['key', 'a']),
    alerts: async (tab) => {
      const page = await this.#witness.into(this.#tabId(tab));
      await this.#canAnswer(tab, page);
      await page.evaluate('does.message()');
    },
    answers: async () => {
      const { tab, page } = this.#asking ?? {};
      this.#asking = undefined;
      const isThere = (await this.#windows()).some(({ tabs }) =>
        tabs.some(({ id }) => this.#names.tabs.get(id) === tab),
      );
      if (!isThere) return;
      await page?.send('Page.handleJavaScriptDialog', { accept: false });
      await page?.leave();
    },
    believes: async (win) => {
      const id = this.#real.all.get(win)!;
      if (this.#x.names(id, '_NET_WM_STATE').includes('_NET_WM_STATE_HIDDEN')) await this.#real.does(['veils', win]);
      this.#x.pretend(id, true);
      this.#x.finish();
    },
    doubts: (win) => {
      this.#x.pretend(this.#real.all.get(win)!, false);
      this.#x.finish();
    },
    learns: (win) => {
      this.#x.repeat(this.#real.all.get(win)!);
      this.#x.finish();
    },
  };

  // ---- what can be seen

  /** When nothing changes any more. */
  async rests(): Promise<BrowserView> {
    let [last, isLoading] = ['', false];
    for (let since = Date.now(); Date.now() - since < (isLoading ? LOADS_MS : REST_MS); await sleep(20)) {
      const windows = await this.#windows();
      isLoading = windows.some(({ tabs }) => tabs.some(({ status }) => status === 'loading'));
      const now = JSON.stringify([
        await this.#real.rests(),
        this.#real.heard.length,
        this.#typed.length,
        await this.#ask('log.length'),
        windows,
      ]);
      if (now !== last) [last, since] = [now, Date.now()];
    }
    const log = (await this.#ask('log.splice(0)')) as Log;
    const asked = this.#real.heard.flatMap((event) => (event.is === 'wants' && !event.isByPerson ? [event.win] : []));
    const lifted = this.#real.heard.flatMap((event) => (event.is === 'lifted' ? [event.win] : []));
    await this.#namesAll(log);
    this.#real.heard = [];
    const { all } = this.#real;
    const nameOf = (id: Win): Win => [...all].find(([, one]) => one === id)?.[0] ?? NONE;
    const windows = await this.#windows();
    const last2 = await Promise.all(
      [EVERY_KIND, ['normal']].map((kinds) =>
        this.#ask(
          `chrome.windows.getLastFocused({ windowTypes: ${JSON.stringify(kinds)} }).then((w) => w.id, () => -1)`,
        ),
      ),
    );
    // Those of a private session the extension does not see.
    const pageOf = (n: number): string => {
      const tab = windows.flatMap(({ tabs }) => tabs).find(({ title }) => title?.split(' ')[1] === String(n));
      return tab ? `tab ${this.#names.tabs.get(tab.id)}` : 'a private one';
    };
    const isNamed = ({ id, tabs }: SeenWindow): boolean => {
      const win = all.get(this.#names.windows.get(id)!);
      const title = tabs.find(({ active }) => active)?.title ?? '';
      const name = win === undefined ? '' : this.#x.text(win, '_NET_WM_NAME');
      return name === title || name.startsWith(`${title} - `);
    };
    return {
      screen: viewOf(this.#x, all),
      asked: wanted(asked.map(nameOf)),
      lifted: lifted.map(nameOf),
      heard: said(log, this.#names),
      typed: this.#typed.splice(0).map(pageOf),
      windows: told(windows, this.#names),
      last: last2.map((id) => this.#names.windows.get(Number(id)) ?? NONE),
      named: windows.filter(isNamed).map(({ id }) => this.#names.windows.get(id)!),
      hasMenu: hasMenu(this.#x),
    };
  }
}
