// A person with two apps and Chrome on a screen of X11, agents that use Chrome meanwhile, and beside that the same screen
// without agents. The program's part, the extension, the helper and its core are the real ones. The X server, the window
// manager and Chrome are imitations (test/harness), and each comes to its messages when it likes.
import { passes } from '../../harness/own-clock.ts';
import { NONE, type Win } from '../../../src/core/names.ts';
import { Helper, type Screen } from '../../../src/os/front-helper.ts';
import { type Start, watchFront } from '../../../src/os/front-watch.ts';
import { Channel } from '../../../src/program/channel.ts';
import { Frames, frame } from '../../../src/program/framing.ts';
import { Front } from '../../../src/program/front.ts';
import type { JsonObject, ToExtension, ToProgram } from '../../../src/shared/channel.ts';
import type { TabId } from '../../../src/shared/names.ts';
import {
  Browser,
  BROWSER,
  type Mirror,
  type Click,
  type Reaction,
  type Tab,
  type Who,
  type Window,
} from '../../harness/browser-imitation.ts';
import { happens, runsIn } from '../../harness/extension.ts';
import type { Act } from '../../harness/window-acts.ts';
import { BROWSER_APP, type Manager, type WindowManager } from '../../harness/window-manager.ts';
import { screenOf, Server } from '../../harness/x11-imitation.ts';
import { must } from '../core/broken.ts';
import { acts, managerOn, Twin } from './front-twin.ts';

/** Why the extension can't do something for an agent: the person or an agent closed it meanwhile, or let go of it. */
const GONE = /^(No (tab|window) with id|Debugger is not attached|Nobody uses the tab)/;

/** All that can go on without a timer has. */
async function settled(): Promise<void> {
  for (let i = 0; i < 2; i++) await new Promise((next) => setImmediate(next));
}
/** The helper, in a process of its own. */
interface Process {
  readonly id: number;
  helper: Helper | undefined;
  /** For it, and what it said. */
  readonly lines: string[];
  readonly said: string[];
  /** When it wants to look again. */
  due: number;
  /** The program heard from it. */
  isHeard: boolean;
  isEnding: boolean;
  readonly hears: (line: string) => void;
  readonly ends: () => void;
}

/** Who does something when it likes. `news`: of the browser, for the extension. `words`: of the helper, for the program. */
export const ACTORS = ['manager', 'browser', 'news', 'program', 'extension', 'words', 'helper'] as const;
export type Actor = (typeof ACTORS)[number];

type Hears = (piece: Buffer) => void;
/** Who does or says what, for the story of a play. */
type Tells = (who: string, ...what: readonly unknown[]) => void;

export class World {
  readonly server = new Server();
  readonly real: WindowManager;
  /** In each way in which it can have gone without agents. */
  twins: readonly Twin[];
  /** Nothing else happens until all is at rest again. */
  readonly isCalm: boolean;
  readonly browser: Browser;
  readonly #front: Front;
  readonly #channel: Channel;
  #hears: Hears = () => {};
  /** On their way. */
  readonly #toProgram: ToProgram[] = [];
  readonly #toExtension: ToExtension[] = [];
  /** The window manager is not through yet with what the person or an app did. */
  #isActing = false;
  #processes: readonly Process[] = [];
  #started = 0;
  #seed = 1;
  /** That one comes last, whenever anybody else has something to do. */
  slow: Actor | undefined;
  /** What the person sees, while nothing of that may change. */
  #still: string | undefined;
  /** What the helper did to the screen. */
  readonly did: string[] = [];
  readonly #tells: Tells;

  constructor(manager: Manager, isCalm: boolean, tells: Tells = () => {}) {
    [this.isCalm, this.#tells] = [isCalm, tells];
    this.server.now = Date.now();
    this.real = managerOn(this.server, manager);
    this.twins = [new Twin(manager)];
    const mirror: Mirror = {
      both: (here, act) => this.#both(here, () => this.#mirrors(act)),
      pins: (here, isOn) =>
        this.#both(here, () => void (this.twins = this.twins.flatMap((twin) => twin.pins(isOn, this.#hadAgents)))),
      finds: (here, win) => {
        if (!this.#hadAgents) return here();
        this.#both(here, () => void (this.twins = this.twins.flatMap((twin) => twin.finds(win))));
      },
      counts: (win, isHeard) =>
        this.#both(
          () => {},
          () => void (this.twins = this.twins.flatMap((twin) => twin.counts(win, isHeard))),
        ),
      opensLink: (by) => {
        // What comes of a click in a page of an agent stays where it is, and the person goes there. A page that no agent uses
        // any more is of whoever is in it.
        if (by && this.isUsed(by)) return (here, there) => this.#both(here, () => this.#mirrors(['asks', there]));
        const isTheirs = (one: Win): boolean => takesTabs(one, by?.window.isSecret ?? false);
        for (const twin of this.twins) twin.opensLink(isTheirs, by !== undefined, this.#hadAgents);
        return (here, there) =>
          this.#both(here, () => {
            this.twins = this.twins.flatMap((twin) => twin.asksForLink(isCalm ? undefined : there));
          });
      },
    };
    this.browser = new Browser(this.server, mirror);
    const takesTabs = (one: Win, ofSecret: boolean): boolean =>
      this.browser.windows.some(({ win, kind, isSecret }) => win === one && kind === 'normal' && isSecret === ofSecret);
    runsIn((name, given) =>
      name === 'port.postMessage' ? void this.#toProgram.push(given[0] as ToProgram) : this.browser.calls(name, given),
    );
    const input = {
      on: (name: string, hears: Hears): void => {
        if (name === 'data') this.#hears = hears;
      },
    };
    const frames = new Frames();
    const output = {
      on: () => {},
      write: (piece: Buffer) => void this.#toExtension.push(...frames.push(piece).map((text) => JSON.parse(text))),
    };
    this.#channel = new Channel(input as never, output as never, () => {});
    this.#front = new Front(this.#channel, { watchFront: (extension) => watchFront(extension, this.#starts) });
  }
  async begins(): Promise<void> {
    void this.#channel.ask('begin', { same: false, isFrontKept: true });
    await this.rests();
    // The extension's clock runs on from play to play. If each begins at the same tick of it, it always goes the same way.
    while (!this.#toProgram.some((message) => 'ping' in message)) this.#passes(1);
    this.#seed = 1;
    await this.rests();
  }
  /** Nothing of this is left for the next one: there is one extension for all. */
  async ends(): Promise<void> {
    for (const window of this.browser.windows) this.browser.closes(window);
    await this.waits(130_000);
  }

  // ---- who does something when

  #dice(sides: number): number {
    this.#seed = (this.#seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor(this.#seed / 65_536) % sides;
  }
  #passes(ms: number): void {
    passes(ms);
    for (const { server } of [this.real, ...this.twins.map(({ manager }) => manager)]) server.now = Date.now();
  }
  #managerSteps(): void {
    this.real.step((message) => this.#tells('manager hears', message.does));
  }
  /** While the helper looks at the screen, or until the browser is through with all. */
  #onScreen(isMeanwhile: boolean): boolean {
    const { real, browser, slow } = this;
    const isReady = browser.isBusy && !(isMeanwhile && ((this.isCalm && browser.isShowing) || slow === 'browser'));
    const isBusy = real.isBusy && !(isMeanwhile && slow === 'manager');
    if (!isBusy && !isReady) return false;
    if (isBusy && (!isReady || this.#dice(2) > 0)) this.#managerSteps();
    else browser.step(this.#dice(4) === 0);
    return true;
  }
  /** One of those that have something to do does the next part of it. */
  async #step(): Promise<boolean> {
    const { real, browser, server } = this;
    this.#isActing &&= real.isBusy;
    const now = Date.now();
    // Only a very busy computer lets the helper hear of a new window when it can be seen already.
    const waits = this.isCalm && browser.isShowing && this.hasHelper && server.toHelper.length > 0;
    const all: readonly (readonly [Actor, boolean, () => void | Promise<void>])[] = [
      ['manager', real.isBusy, () => this.#managerSteps()],
      ['browser', browser.isBusy && !waits, () => browser.step(this.#dice(4) === 0)],
      ['news', browser.hasNews, () => (browser.tellsExtension(), settled())],
      ['program', this.#toProgram.length > 0, () => this.#programHears(this.#toProgram.shift()!)],
      ['extension', this.#toExtension.length > 0, () => this.#extensionHears(this.#toExtension.shift()!)],
      ...this.#processes.flatMap((one) => [
        ['words', one.said.length > 0, () => this.#hearsHelper(one)] as const,
        [
          'helper',
          !one.helper || one.isEnding || one.lines.length > 0 || server.toHelper.length > 0 || one.due <= now,
          () => this.#goesOn(one),
        ] as const,
      ]),
    ];
    const ready = all.filter(([, isReady]) => isReady);
    const others = ready.filter(([who]) => who !== this.slow);
    const those = others.length > 0 ? others : ready;
    if (those.length === 0) return false;
    if (this.#dice(3) === 0) this.#passes(1);
    await those[this.#dice(those.length)]![2]();
    if (server.takesKeys(real.front)) for (const twin of this.twins) twin.comes(real.front);
    if (this.#still !== undefined)
      must(this.#still === this.#sight, `nothing moves, not even for a moment\n  ${this.#still}\n  ${this.#sight}`);
    return true;
  }
  /** Where the keys go, the desktop, and the person's windows on it, the lowest first. */
  get #sight(): string {
    const { real, server, twins } = this;
    const theirs = real.stack.filter((win) => twins[0]!.has(win) && real.isSeen(win));
    return `keys ${server.focus}, desktop ${real.desk}, windows ${theirs.join(' < ')}, ${this.#pages()}`;
  }
  /** The one in front of each of the person's windows. In that of the agents they see what those do. */
  #pages(but: readonly Window[] = []): string {
    const isOurs = ({ tabs }: Window): boolean => tabs.some(({ url }) => url.startsWith('chrome-extension:'));
    const all = this.browser.windows.filter((one) => this.twins[0]!.has(one.win) && !isOurs(one));
    const theirs = all.filter((one) => !but.includes(one));
    return `pages ${theirs.map(({ win, front }) => `${front.id} in ${win}`).join(', ')}`;
  }
  #programHears(message: ToProgram): Promise<void> {
    this.#tells('program hears', message);
    // What a page of an agent opens is the agent's too.
    if ('is' in message && message.is.on === 'popup' && message.is.attached) {
      this.own.add(message.is.tab);
      this.#used.set(message.is.tab, true);
    }
    must(!('error' in message) || GONE.test(message.error), 'the extension does what it is asked', message);
    this.#hears(frame(JSON.stringify(message)));
    // An agent stays where it is, as soon as it hears that its page asks. Until then nobody can use the browser.
    if ('is' in message && message.is.on === 'cdp' && message.is.method === 'Page.javascriptDialogOpening') {
      const { tab } = message.is;
      this.#asks(this.#channel.ask('cdp', { tab, method: 'Page.handleJavaScriptDialog', params: { accept: false } }));
    }
    return settled();
  }
  #extensionHears(message: ToExtension): Promise<void> {
    this.#tells('extension hears', message);
    happens('port.onMessage', message);
    return settled();
  }
  #hearsHelper(one: Process): Promise<void> {
    const line = one.said.shift()!;
    one.isHeard = true;
    this.#tells('program hears the helper', line);
    one.hears(line);
    return settled();
  }
  async steps(count: number, seed: number): Promise<void> {
    this.#seed = seed;
    for (let i = 0; i < count; i++) if (!(await this.#step())) return;
  }
  /** Until nobody has anything to do. */
  async rests(): Promise<void> {
    for (let i = 0, quiet = 0; i < 20_000; i++) {
      if (await this.#step()) quiet = 0;
      else if (++quiet > 3) {
        must(this.#waiting === 0, 'every agent has been answered');
        this.#users.clear();
        return this.twins.forEach((twin) => twin.late.forEach((win) => twin.comes(win)));
      } else {
        const next = Math.min(...this.#processes.map(({ due }) => due));
        this.#passes(next === Infinity ? 300 : Math.max(1, next - Date.now()));
        await settled();
      }
    }
    throw Error('It never rests.');
  }
  /** In parts, or the extension would take the program for dead. Nobody is stuck for that long with something to do. */
  async waits(ms: number): Promise<void> {
    await this.rests();
    for (let left = ms; left > 0; left -= 5_000) {
      this.#passes(Math.min(left, 5_000));
      await this.rests();
    }
  }

  // ---- the helper

  readonly #starts: Start = (hears, ends) => {
    const one: Process = {
      id: ++this.#started,
      helper: undefined,
      lines: [],
      said: [],
      due: Infinity,
      isHeard: false,
      isEnding: false,
      hears,
      ends,
    };
    this.#processes = [...this.#processes, one];
    return { reads: (line) => void one.lines.push(line), ends: () => void (one.isEnding = true) };
  };
  /** As in src/os/front.linux.ts. */
  async #goesOn(one: Process): Promise<void> {
    if (!one.helper) {
      this.server.forgetsHelper();
      const isRunning = (id: number): boolean => this.#processes.some((other) => other.id === id);
      const says = (line: string): void => {
        one.said.push(line);
        if (line === 'ready') this.#isWatched();
      };
      one.helper = new Helper(this.#screen(), { browser: BROWSER, own: one.id, isRunning, says });
    }
    const next = one.helper.looks();
    one.due = next === undefined ? Infinity : Date.now() + next;
    const lines = one.lines.splice(0, 1 + this.#dice(3));
    for (const line of lines) {
      this.#tells('helper reads', line);
      one.helper.reads(line);
    }
    if (lines.length > 0) one.due = Date.now();
    else if (one.isEnding) {
      one.helper.ends();
      await this.#isGone(one);
    }
  }
  /** From now on. */
  #isWatched(): void {
    this.twins = this.twins.flatMap((twin) => twin.isWatched());
    // Nobody can ask a window manager what was used last, so a helper goes by what is highest.
    for (const { manager } of [{ manager: this.real }, ...this.twins]) manager.isUsedAsStacked(this.real.stack);
  }
  async #isGone(one: Process): Promise<void> {
    this.#processes = this.#processes.filter((other) => other !== one);
    one.ends();
    await settled();
  }
  get hasHelper(): boolean {
    return this.#processes.some(({ helper }) => helper);
  }
  #kills = 0;
  /** One that ends before the program heard from it cannot work there, and no other is started. */
  async kills(): Promise<void> {
    // The program gives up if one after the other ends.
    if (++this.#kills % 5 === 0) await this.waits(60_000);
    for (const one of this.#processes) if (one.isHeard) await this.#isGone(one);
  }
  #screen(): Screen {
    const screen = screenOf(this.server, this.real.name, () => {
      while (this.#dice(4) === 0) if (!this.#onScreen(true)) return;
    });
    const changes = ['write', 'remove', 'activate', 'minimise', 'moveTo', 'showDesk', 'setState', 'focus'] as const;
    const noted = [...changes, 'lower', 'putOver', 'putUnder', 'pretend', 'repeat'] as const;
    const notes = noted.map((name) => {
      const does = screen[name] as (...given: unknown[]) => void;
      const known = (...given: unknown[]): void => {
        this.did.push(`${name} ${given.join(' ')}`);
        this.#tells('helper does', name, ...given);
        does(...given);
      };
      return [name, known];
    });
    return { ...screen, ...Object.fromEntries(notes) };
  }

  // ---- what the person and the apps do

  /** Whose doing something was in each window of the browser since the last time that all was at rest. */
  readonly #users = new Map<Win, Who>();
  /** Nobody can tell what comes of whom if the person and an agent use a page at the same time. */
  async takesTurns(win: Win, who: Who): Promise<void> {
    if ((this.#users.get(win) ?? who) !== who) await this.rests();
    this.#users.set(win, who);
  }

  both(act: Act): void {
    // Nobody does two things in the same ms, and a window manager compares times.
    this.#passes(1);
    this.#both(
      // The helper does this too, and knows its own.
      () => (act[0] === 'wants' ? this.server.asks(act[1], 'person') : acts(this.real, act)),
      () => this.#mirrors(act),
      // A menu can take the click.
      act[0] === 'clicks' && this.browser.hasTheirMenu,
    );
  }
  /** When the window manager comes to it, the same happens on the screen without agents. */
  #both(here: () => void, there: () => void, canBeNothing = false): void {
    this.#isThrough();
    this.#isActing = true;
    const before = this.server.toManager.length;
    here();
    if (this.server.toManager.length > before) this.server.adds(there);
    else if (!canBeNothing) there();
  }
  /** One act comes after the other. What comes of two at once is up to the window manager. */
  #isThrough(): void {
    if (this.#isActing) while (this.real.isBusy) this.#managerSteps();
  }
  /** In another app. Until that has started Chrome, Chrome has long heard of what the person did before. */
  opensLink(): void {
    while (this.#onScreen(false));
    this.browser.opensLink();
  }
  #mirrors(act: Act): void {
    this.#tells('person or app', act, 'by now also without agents');
    const [name, win, app] = act;
    if (name === 'opens' && app === BROWSER_APP && this.hasHelper && !this.isCalm) {
      const later = this.twins.map((twin) => twin.copy());
      for (const twin of later) twin.isLate(win, [act]);
      this.twins = [...this.twins, ...later];
      for (const twin of this.twins.slice(0, -later.length)) this.#mirrorsIn(twin, act);
    } else for (const twin of this.twins) this.#mirrorsIn(twin, act);
  }
  #mirrorsIn(twin: Twin, act: Act): void {
    const { real } = this;
    twin.manager.saysNo = real.saysNo;
    const [name, about] = act;
    if (name === 'switches') return twin.switches(act[1], real.picked);
    if (name === 'goes' || name === 'opens') return twin.does(act);
    const win = name === 'clicks' && !real.isSeen(about as Win) ? NONE : (about as Win);
    if (win === NONE || twin.has(win) || twin.late.includes(win))
      return twin.does([name, win, ...act.slice(2)] as unknown as Act);
    if (!real.windows.has(win)) return;
    if (name === 'asks') twin.enters(win, real, 'asks');
    if (name === 'clicks' || name === 'wants') twin.enters(win, real, 'wants');
  }
  /** They did something of which nobody knows what it was for, and what the browser does within ten seconds can be that. */
  get hasSigned(): boolean {
    return this.server.now - this.server.signed < 11_000;
  }
  /** The person clicks on something that is no window, such as a message, or uses a shortcut that works everywhere. */
  actsElsewhere(isByKey: boolean): void {
    this.#passes(1);
    if (isByKey && this.real.front !== NONE) for (const isOver of [false, true]) this.server.grabs(isOver);
    else this.server.pressesElsewhere();
  }
  /** The person clicks into a page, or on the answer to what it asks. */
  clicks(win: Win, reaction: Click = 'nothing'): void {
    this.both(['clicks', win]);
    const last = this.server.toManager.at(-1);
    const follows = last?.follows;
    if (last)
      last.follows = (manager) => {
        this.browser.reaction = reaction;
        follows?.(manager);
      };
  }

  // ---- what agents do

  /** From then on a mark for attention can end before the person has been there (SPEC-EXTENDED.md, 18). */
  #hadAgents = false;
  /** So many agents have asked for something and wait for the answer. */
  #waiting = 0;
  /** What they wait for can be gone by then. */
  #asks(what: Promise<unknown>): void {
    const answered = (): void => {
      this.#waiting--;
    };
    this.#hadAgents = true;
    this.#waiting++;
    void what.then(answered, answered);
  }
  /** A key of an agent took the keyboard out of the page there, as one of the person's would. */
  readonly left = new Set<Tab>();
  /** Tabs that they opened, or that their pages did. */
  readonly own = new Set<number>();
  /** Tabs that are attached, and whether a script runs there now. */
  readonly #used = new Map<number, boolean>();
  /** Until the extension answered that it is. */
  readonly #attached = new Map<number, Promise<unknown>>();
  isUsed = ({ id }: Tab): boolean => this.#used.has(id);
  /** An agent does something that the person does not see at all, if nothing else happens meanwhile. */
  async unseen(does: () => void): Promise<void> {
    if (!this.isCalm) return does();
    this.#still = this.#sight;
    try {
      does();
      await this.rests();
    } finally {
      this.#still = undefined;
    }
  }
  /** In all windows of theirs but these the person sees the same page as before. */
  async aside(windows: readonly Window[], does: () => void): Promise<void> {
    const before = this.#pages(windows);
    does();
    if (!this.isCalm) return;
    await this.rests();
    must(before === this.#pages(windows), `no other page changes\n  ${before}\n  ${this.#pages(windows)}`);
  }
  /** One uses something that is no tab. The helper runs then, too. */
  uses(): void {
    this.#front.used();
  }
  creates(): void {
    const created = this.#front.create().then((tab) => {
      this.own.add(tab);
      this.#attaches(tab, 'acts');
    });
    this.#asks(created);
  }
  #attaches(tab: TabId, does: 'acts' | 'nothing'): void {
    this.#used.set(tab, does === 'acts');
    const attached = this.#channel.ask('attach', { tab, agents: this.own.has(tab), does });
    this.#attached.set(tab, attached);
    this.#asks(attached);
  }
  attaches(tab: Tab): void {
    this.#front.used();
    this.#attaches(tab.id as TabId, 'acts');
  }
  presses(tab: Tab, reaction: Reaction): void {
    this.#does(tab, reaction, 'Input.dispatchMouseEvent', { type: 'mousePressed', x: 1, y: 1, button: 'left' });
  }
  /** The Tab key. Nothing in the page takes the keyboard, so that goes out of it. */
  goesOut(tab: Tab): void {
    this.left.add(tab);
    this.#does(tab, 'nothing', 'Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Tab' });
  }
  /** A script does that by itself. */
  runs(tab: Tab, reaction: Reaction): void {
    this.#does(tab, reaction, 'Runtime.evaluate', { userGesture: true });
  }
  /** As in src/program/browser.ts and src/program/relay/input.ts. */
  #does(tab: Tab, reaction: Reaction, method: string, params: JsonObject): void {
    if (!this.#used.get(tab.id)) this.attaches(tab);
    const its = { tab: tab.id as TabId };
    const acts = async (): Promise<void> => {
      await this.#attached.get(tab.id);
      await this.#front.ready();
      if (method.startsWith('Input.')) await this.#channel.ask('ready', its);
      await this.#front.ready();
      this.browser.reactions.set(tab, reaction);
      await this.#channel.ask('cdp', { ...its, method, params });
    };
    this.#asks(acts());
  }
  /** Its script is over, and what the page does can still come of that for a minute. */
  leaves(tab: Tab): void {
    this.#attaches(tab.id as TabId, 'nothing');
  }
  detaches(tab: Tab): void {
    this.#used.delete(tab.id);
    this.#asks(this.#channel.ask('detach', { tab: tab.id as TabId }));
  }
  closesTab(tab: Tab): void {
    this.#asks(this.#channel.ask('close', { tab: tab.id as TabId }));
  }
}
