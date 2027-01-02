// The imitated Chrome on a screen with an imitated window manager, doing what test/harness/browser-acts.ts says, and whether it
// can come to what the real one came to.
import { NONE, type Win } from '../../src/core/names.ts';
import type { Screen } from '../../src/os/front-helper.ts';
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
} from './browser-acts.ts';
import { Browser, type Tab, type Window } from './browser-imitation.ts';
import './chrome-api.ts';
import { type Act, type Acts, ofProgram, onImitation, viewOf } from './window-acts.ts';
import { type Manager, managerOf, type WindowManager } from './window-manager.ts';
import { screenOf, Server } from './x11-imitation.ts';

export type Any = Act | BrowserAct;
/** One act, and in which of the many ways it goes on from there. */
export type Step = readonly [act: Any, seed: number];

declare const chrome: never;
/** There is one extension for all browsers of this process. */
const log: Parameters<typeof said>[0][number][] = [];
records(chrome, log);

export class Imitated {
  readonly manager: WindowManager;
  readonly browser: Browser;
  readonly #server = new Server();
  /** The windows by the numbers of the test. */
  readonly all = new Map<Win, Win>();
  readonly names: Names = { windows: new Map(), tabs: new Map() };
  readonly #typed: Tab[] = [];
  #seed = 1;
  /** One of them is faster than the others. */
  #first = 0;

  readonly #x: Screen;
  readonly #ofScreen: Acts;

  constructor(name: Manager) {
    this.manager = managerOf(name, this.#server);
    this.#x = screenOf(this.#server, name);
    this.#ofScreen = { ...onImitation(this.manager), ...ofProgram(this.#x, this.#id) };
    const only = (here: () => void): void => here();
    this.browser = new Browser(this.#server, {
      both: only,
      pins: only,
      finds: only,
      opensLink: () => only,
      counts: () => {},
    });
    // The real one can say no to an app that was not in front.
    this.manager.saysNo = () => this.#dice(2) === 0;
  }
  static async after(name: Manager, steps: readonly Step[]): Promise<{ one: Imitated; view: BrowserView }> {
    const one = new Imitated(name);
    log.length = 0;
    one.browser.opensWindow('normal', { who: 'person' });
    let view = await one.rests();
    for (const [act, seed] of steps) {
      one.#seed = seed + 1;
      one.#first = seed % 4;
      await one.does(act);
      view = await one.rests();
    }
    return { one, view };
  }
  #dice(sides: number): number {
    this.#seed = (this.#seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor(this.#seed / 65_536) % sides;
  }
  /** Until nobody has anything to do. */
  async #goesOn(): Promise<void> {
    const { manager, browser } = this;
    for (;;) {
      const all = [
        [manager.isBusy, () => manager.step()],
        [browser.isBusy, () => browser.step(this.#dice(4) === 0)],
        [browser.hasNews, () => browser.tellsExtension()],
      ] as const;
      const ready = all.filter(([isReady]) => isReady);
      if (ready.length === 0) return;
      if (this.#dice(3) === 0) this.#server.now++;
      const first = all[this.#first];
      const isIts = first?.[0] === true && this.#dice(8) > 0;
      (isIts ? first : ready[this.#dice(ready.length)]!)[1]();
    }
  }
  async #asks(name: string, ...given: readonly unknown[]): Promise<unknown> {
    const answer = this.browser.calls(name, given);
    await this.#goesOn();
    return answer;
  }

  window(win: Win): Window {
    return this.browser.windows.find((one) => one.win === this.all.get(win))!;
  }
  tabs(): readonly Tab[] {
    return this.browser.windows.filter(({ isSecret }) => !isSecret).flatMap(({ tabs }) => tabs);
  }
  tabNumber = ({ id }: Tab): number => this.names.tabs.get(id)!;
  #tab = (tab: number): Tab => this.tabs().find((one) => this.tabNumber(one) === tab)!;

  readonly #id = (win: Win): Win => this.all.get(win) ?? NONE;
  readonly #ofBrowser: { readonly [Name in keyof BrowserActs]: (...given: Parameters<BrowserActs[Name]>) => unknown } =
    {
      opensWindow: (kind, isBehind, isSecret) => {
        this.browser.opensWindow(kind, { who: 'person', isBehind, isSecret });
      },
      opensLink: () => this.browser.opensLink(),
      addsTab: (win, isBehind) => this.#calls('tabs.create', { windowId: this.window(win).id, active: !isBehind }),
      showsTab: (tab) => this.#calls('tabs.update', this.#tab(tab).id, { active: true }),
      closesTab: (tab) => this.#calls('tabs.remove', this.#tab(tab).id),
      movesTab: (tab, win) => this.#calls('tabs.move', this.#tab(tab).id, { windowId: this.window(win).id }),
      partsTab: (tab, isBehind) => this.#calls('windows.create', { tabId: this.#tab(tab).id, focused: !isBehind }),
      brings: (win) => this.#calls('windows.update', this.window(win).id, { focused: true }),
      closesWindow: (win) => this.#calls('windows.remove', this.window(win).id),
      flashes: (win, isOn) => this.#calls('windows.update', this.window(win).id, { drawAttention: isOn }),
      presses: async (tab, reaction) => {
        const one = this.#tab(tab);
        const tabId = one.id;
        if (reaction !== 'menu') await this.#closesMenu(one);
        this.browser.reactions.set(one, reaction);
        this.#calls('debugger.attach', { tabId });
        this.#calls('debugger.sendCommand', { tabId }, 'Input.dispatchMouseEvent', { type: 'mousePressed' });
      },
      goesOut: async (tab) => {
        const one = this.#tab(tab);
        const tabId = one.id;
        await this.#closesMenu(one);
        this.#calls('debugger.attach', { tabId });
        this.#calls('debugger.sendCommand', { tabId }, 'Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab' });
      },
      clicksPage: async (win, reaction) => {
        if (reaction !== 'menu') await this.#closesMenu(this.window(win).front);
        this.browser.reaction = reaction;
        this.#server.presses(this.#id(win));
      },
      types: () => {
        const { typed } = this.browser;
        if (typed) this.#typed.push(typed);
      },
      alerts: (tab) => this.browser.does(() => this.browser.shows(this.#tab(tab), 'person')),
      answers: () => {
        for (const tab of this.tabs()) this.browser.does(() => this.browser.answers(tab, 'person'));
      },
      believes: (win) => {
        if (this.#server.states(this.#id(win)).includes('HIDDEN')) this.#ofScreen.veils(win);
        this.#x.pretend(this.#id(win), true);
      },
      doubts: (win) => this.#x.pretend(this.#id(win), false),
      learns: (win) => this.#x.repeat(this.#id(win)),
    };
  /** The test tells the page first what it does next, and that closes its menu. */
  #closesMenu(tab: Tab): Promise<void> {
    this.browser.does(() => this.browser.closesMenu(tab));
    return this.#goesOn();
  }
  #calls(name: string, ...given: readonly unknown[]): void {
    void this.browser.calls(name, given);
  }
  async does([name, ...given]: Any): Promise<void> {
    this.#server.now += 1_000;
    // Plain windows keep the numbers of the test here.
    if (name === 'opens') this.all.set(given[0] as Win, given[0] as Win);
    await ({ ...this.#ofScreen, ...this.#ofBrowser }[name] as (...all: unknown[]) => unknown)(...given);
  }
  async rests(): Promise<BrowserView> {
    await this.#goesOn();
    const { browser } = this;
    const heard = log.splice(0);
    for (const win of this.all.keys()) if (!this.manager.windows.has(this.all.get(win)!)) this.all.delete(win);
    for (const { win, id } of browser.windows) {
      if ([...this.all.values()].includes(win)) continue;
      const name = nextWin(this.all, this.names);
      this.all.set(name, win);
      this.names.windows.set(id, name);
    }
    namesTabs(heard, this.names);
    const nameOf = (id: Win): Win => [...this.all].find(([, one]) => one === id)?.[0] ?? NONE;
    const { toHelper } = this.#server;
    const asked = toHelper.flatMap((one) => (one.is === 'wants' && !one.isByPerson ? [one.win] : []));
    const lifted = toHelper.flatMap((one) => (one.is === 'lifted' ? [one.win] : []));
    this.#server.toHelper = [];
    const every = { populate: true, windowTypes: EVERY_KIND };
    const windows = (await this.#asks('windows.getAll', every)) as readonly SeenWindow[];
    const last = [];
    for (const windowTypes of [EVERY_KIND, ['normal']])
      last.push(
        await this.#asks('windows.getLastFocused', { windowTypes }).then(
          (found) => this.names.windows.get((found as SeenWindow).id) ?? NONE,
          () => NONE,
        ),
      );
    return {
      screen: viewOf(this.#x, this.all),
      asked: wanted(asked.map(nameOf)),
      lifted: lifted.map(nameOf),
      heard: said(heard, this.names),
      typed: this.#typed.splice(0).map((tab) => (tab.window.isSecret ? 'a private one' : `tab ${this.tabNumber(tab)}`)),
      windows: told(windows, this.names),
      last,
      named: windows.map(({ id }) => this.names.windows.get(id)!),
      hasMenu: hasMenu(this.#x),
    };
  }
}

export const short = ({ screen, asked, lifted, heard, typed, windows, last, named, hasMenu }: BrowserView): string =>
  [
    `in front ${screen.front}, desktop ${screen.desk}, from the lowest ${screen.stack
      .map(
        (win, i) =>
          `${win} (${[screen.looks[i]!.states, screen.looks[i]!.isIconic && 'iconic', screen.looks[i]!.isUrgent && 'urgent', screen.looks[i]!.desk].filter((one) => one !== false && one !== '').join(' ')})`,
      )
      .join(' < ')}`,
    `wanted ${asked.join(' ') || 'nothing'}${lifted.length > 0 ? `, over all others ${lifted.join(' ')}` : ''}`,
    `heard ${heard.join('; ') || 'nothing'}${typed.length > 0 ? `, typed in ${typed.join(' ')}` : ''}`,
    windows.join('; '),
    `last ${last.join(' and of the normal ones ')}, with its title ${named.join(' ')}${hasMenu ? ', and a menu' : ''}`,
  ].join('\n         ');

/** So often it is tried again in which order all of them come to their messages, until one is like the real one. */
const TRIES = 300;
/** `steps` with this act too, if it can come to `seen`. If not, all that it came to. */
export async function agrees(
  manager: Manager,
  steps: readonly Step[],
  act: Any,
  seen: BrowserView,
): Promise<readonly Step[] | ReadonlySet<string>> {
  const [wanted, others] = [JSON.stringify(seen), new Set<string>()];
  for (let seed = 0; seed < TRIES; seed++) {
    const all = [...steps, [act, seed] as const];
    const { view } = await Imitated.after(manager, all);
    if (JSON.stringify(view) === wanted) return all;
    others.add(short(view));
  }
  return others;
}
