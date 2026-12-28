// The browser as the rest of the program sees it: tabs by number, Playwright's pages for them, and what happens there.
// It decides nothing. Who may use a tab, who answers a question and when a tab is let go is the core's.
import type { BrowserContext, Download, Frame, Page } from 'playwright-core';
import { chromium } from 'playwright-core';
import type { BrowserEvent, Does, Hello, Json, JsonObject, Op, Ops } from '../shared/channel.ts';
import type { TabId } from '../shared/names.ts';
import { system } from '../os/system.ts';
import { type Channel, TabGone } from './channel.ts';
import { Connecting } from './connecting.ts';
import { Front } from './front.ts';
import { credentialsIn } from './relay/credentials.ts';
import { giveOnlyToPage } from './relay/given.ts';
import {
  changeRequests,
  clickOneByOne,
  findIn,
  type Found,
  giveOwnSetContent,
  guidOf,
  idOf,
  targetOf,
  typeWithoutKeys,
  until,
} from './relay/inside.ts';
import type { Line } from './relay/line.ts';
import type { Numbers } from './relay/numbers.ts';
import { quietly, Relay } from './relay/relay.ts';

export type { Found };

/** `agents`: opened by an agent, or by a page of one. `person`: one of the person's that a script uses. */
export type Owner = 'agents' | 'person';

export interface World {
  /** Null: the tab's own. The others are those of frames that run apart. */
  readonly session: string | null;
  readonly world: number;
}

export interface Question {
  readonly id: number;
  readonly kind: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  readonly message: string;
  readonly suggested: string;
}

/**
 * Why a click or key was not sent. `asleep`: Chrome draws nothing in this tab of the person until they have gone to it.
 * `no way back`: in Vivaldi the tab in front could not be given its keyboard back.
 */
export type NoInput = 'asleep' | 'no way back';

export type TabEvent =
  | Exclude<BrowserEvent, { readonly on: 'cdp' | 'detached' | 'front' }>
  | { readonly on: 'opening'; readonly tab: TabId }
  /** Vivaldi gave the keyboard to another tab each time, so a key or a text is not in its page. */
  | { readonly on: 'keyLost'; readonly tab: TabId }
  /** The page stands still until `answer` or `offer` is called, also while the tab is still being connected. */
  | { readonly on: 'question'; readonly tab: TabId; readonly question: Question }
  /** Answered by whoever did it: us, a script's listener, the person, or the browser itself. */
  | { readonly on: 'answered'; readonly tab: TabId; readonly question: number; readonly accepted: boolean }
  /**
   * Asked before tabctl was connected, and answered with no: by the browser, which does not say what the question was, or
   * by us, because nobody could have answered it. Then the kind is unknown too.
   */
  | { readonly on: 'suppressed'; readonly tab: TabId; readonly kind: 'alert' | 'confirm' | 'prompt' | 'unknown' }
  | { readonly on: 'made'; readonly tab: TabId }
  | { readonly on: 'closing'; readonly tab: TabId }
  | { readonly on: 'sent password'; readonly text: string }
  /**
   * A page started a download. The event `download` of the same file, just created, comes directly after it, with the
   * same final address.
   */
  | {
      readonly on: 'pageDownload';
      readonly tab: TabId;
      readonly guid: string;
      readonly url: string;
      readonly name: string;
    }
  | { readonly on: 'cancelDownload'; readonly guid: string }
  /** The browser ended the connection. The next who needs the tab makes a new one: `connect`, or a call of Playwright's. */
  | { readonly on: 'cut'; readonly tab: TabId }
  | { readonly on: 'lost'; readonly tab: TabId; readonly why: string }
  /** The tab shows another address. Told only while it is connected, and after that if it changed meanwhile. */
  | { readonly on: 'went'; readonly tab: TabId; readonly url: string }
  /** From our own script world in a page (src/page/own-world). The page cannot make it say anything. */
  | {
      readonly on: 'said';
      readonly tab: TabId;
      readonly what: string;
      readonly more: Json;
      readonly from: World;
    }
  | { readonly on: 'noInput'; readonly tab: TabId; readonly why: NoInput }
  | { readonly on: 'wentPast'; readonly tab: TabId }
  /** The browser shows a warning in place of the page at `url`, and refuses everything there until `back`. */
  | {
      readonly on: 'warned';
      readonly tab: TabId;
      readonly url: string;
      readonly error: string;
    }
  | {
      readonly on: 'back';
      readonly tab: TabId;
      readonly url: string;
      readonly error: string;
      readonly why: 'certificate' | 'no https' | 'other';
      /** The page that was there before is there again. If not, the tab is blank. */
      readonly asBefore: boolean;
    };

export interface Browser {
  readonly hello: Hello;
  readonly context: BrowserContext;

  call<O extends Op>(op: O, give: Ops[O]['give']): Promise<Ops[O]['get']>;
  onEvent(listener: (event: TabEvent) => void): () => void;

  create(): Promise<TabId>;
  /**
   * Resolves once the tab is connected, also when it was let go or cut before. Safe to repeat: all who ask meanwhile get
   * the same page. Fails when the tab closes (`TabGone`), when the browser refuses, and when it is let go of meanwhile.
   * It has no time limit: a page that stands still answers only when it goes on.
   */
  connect(tab: TabId, owner: Owner): Promise<Page>;
  /** Playwright does not notice: its next command connects the tab again. Also gives up connecting it. Never fails. */
  letGo(tab: TabId): Promise<void>;
  /** Resolves when the browser took the order. The tab is closed when `removed` comes. */
  close(tab: TabId): Promise<void>;
  pageOf(tab: TabId): Page | undefined;
  tabOf(page: Page): TabId | undefined;

  asks(tab: TabId): boolean;
  takeDialog(dialog: object): TabId;
  answer(tab: TabId, question: number, accept: boolean, text?: string): Promise<void>;
  /** Hands the question to the `dialog` listeners of scripts. Without one, Playwright says no by itself. */
  offer(tab: TabId, question: number): void;

  /** Hands an `<input type="file">` to the `filechooser` listeners of scripts, as if the page had just opened its window. */
  choose(tab: TabId, node: number): void;

  /** The page's console and errors, for listeners of a script. Some sites can detect it, so only where one listens. */
  hearConsole(tab: TabId, on: boolean): Promise<void>;
  /**
   * What a function of src/page finds in each frame, that of the page itself first. It runs in Playwright's own script
   * world, so the page does not notice. A page that stands still answers only when it goes on. `patience`: for so long it
   * waits for a frame that runs apart, which is left out then.
   */
  read<T extends Json | object, G extends Json = null>(
    tab: TabId,
    find: (given: G) => T | Promise<T>,
    given?: G,
    patience?: number,
  ): Promise<T[]>;
  /**
   * From now on Playwright and `read` see what the page keeps closed to scripts. For what is there now. What shares the
   * thread with this frame is waited for. A frame of another site can hang, and gets only so long.
   */
  openClosed(frame: Frame, othersMs: number): Promise<void>;
  /** An agent can have this text, and with it references to elements of this tab. They stay good as long as those do. */
  shown(tab: TabId, text: string): void;
  readonly numbers: Numbers;
  callOffInput(tab: TabId): void;
  /** What has not come into the tab yet never does. */
  stopLoading(tab: TabId): Promise<void>;
  /** A page stands in the browser's print window until then. Undefined: that lies over its own tab only. */
  prints(until: Promise<unknown> | undefined): void;
  inputSent(tab: TabId): number;
  /** Whatever Playwright is asked about a tab waits for this first, if it gives something to wait for. */
  beforeEach(wait: (tab: TabId, method: string) => Promise<unknown> | undefined): void;
  /** A tab of an agent is closed only after this, or after two seconds. */
  beforeClosing(wait: (tab: TabId) => Promise<unknown> | undefined): void;

  /** The tab gets what the server of this address sends, whatever the browser warns of. Gives what ends that. */
  pastWarning(tab: TabId, address: string): Promise<() => Promise<void>>;
  wentPast(tab: TabId): boolean;
  knowPast(tab: TabId): void;
  /** Is it known that it warned of nothing in the document that is there now? Fails when that goes meanwhile. */
  vouches(tab: TabId): Promise<boolean>;

  /** Finds something in the document of a frame, out of the page's sight. What was found is gone with the document. */
  findIn<T>(frame: Frame, look: () => T): Promise<Found<T>>;
  quietly<T>(run: () => T): T;
  until<T>(signal: AbortSignal, run: () => T): T;

  /**
   * Presses Enter if `may` says yes, and ends when the page has it. Nothing goes to the browser in between. In Vivaldi all
   * tabs share one keyboard, and a key of Playwright's can wait there until the tab shows another page.
   */
  enter(tab: TabId, may: () => Promise<boolean>): Promise<void>;

  /** Files of downloads that Playwright is told of are looked for here, under their guid. */
  readonly downloads: string;
  downloadStarted(tab: TabId, download: { guid: string; url: string; name: string }): void;
  downloadEnded(guid: string, complete: boolean): void;
  /** Undefined for anything that is not a download of Playwright's. */
  guidOf(download: Download): string | undefined;
  cdp(tab: TabId, method: string, params?: JsonObject): Promise<JsonObject>;
  /** What the browser says in answer to such commands, also of tabs that Playwright does not know. */
  onCdp(listener: (event: BrowserEvent & { readonly on: 'cdp' }) => void): () => void;
  /** An isolated world in the page, or in the frame of the given session. Undefined until it was found. */
  ownWorld(tab: TabId, session?: string): World | undefined;

  /**
   * What a script does in a tab of the person: see relay/use.ts. When Playwright acts for it, the browser sees that by
   * itself. Resolves when the page is ready for it, and never fails.
   */
  use(tab: TabId, does: Does): Promise<void>;
  /** `acts` for every tab of the agents. Undefined while it is not connected. */
  does(tab: TabId): Does | undefined;
  readonly mark: string;
}

export async function openBrowser(channel: Channel, downloads: string): Promise<Browser> {
  const listeners = new Set<(event: TabEvent) => void>();
  const hello = await channel.ask('hello', {});
  const report = (event: TabEvent): void => {
    for (const listener of listeners) listener(event);
  };
  const front = new Front(channel, hello, system);
  const relay = new Relay(channel, hello, report, front);
  // noDefaults: Playwright changes nothing about the browser that it was not asked for
  const playwright = await chromium.connectOverCDP(relay, { noDefaults: true, isLocal: true, artifactsDir: downloads });
  const [context] = playwright.contexts();
  if (!context) throw Error('Playwright has no context for the browser.');
  const pages = new Map<string, Page>();
  const lineOf = (page: object): Line | undefined => {
    for (const [target, known] of pages) if (known === page) return relay.line(relay.tabWith(target));
    return undefined;
  };
  let before: (tab: TabId, method: string) => Promise<unknown> | undefined = () => undefined;
  changeRequests(
    context,
    (page, method) => {
      const line = lineOf(page);
      // if it cannot be connected, Playwright says so
      const ready = (): Promise<unknown> | undefined => line?.ready()?.catch(() => {});
      const first = line && before(line.tab, method);
      const used = (): Promise<unknown> | undefined => {
        const use = line?.use.before(method);
        return use ? use.then(ready) : ready();
      };
      return first ? first.then(used) : used();
    },
    (request) => {
      for (const text of credentialsIn('fetch', request)) report({ on: 'sent password', text });
    },
  );

  // Playwright tells of requests from when somebody asked it to. For what a new page sends at once, asking there is too late.
  const asked = (): void => {};
  context.on('request', asked);
  context.on('response', asked);
  context.on('requestfinished', asked);
  context.on('requestfailed', asked);

  const dialogs = new WeakMap<object, { tab: TabId; id: number }>();
  context.on('dialog', (dialog) => {
    const page = dialog.page();
    const tab = page && relay.tabWith(targetOf(page));
    if (!tab) return;
    const open = relay.questions.get(tab);
    if (open) dialogs.set(dialog, { tab, id: open.question.id });
  });

  const expected = new Map<string, (page: Page) => void>();
  context.on('page', (page) => {
    const target = targetOf(page);
    if (target === undefined) return;
    giveOwnSetContent(page);
    clickOneByOne(page);
    giveOnlyToPage(page);
    // Vivaldi: each key would take the keyboard from the person for a moment, and one of theirs could land in the text.
    if (hello.vivaldi && relay.line(relay.tabWith(target))?.owner === 'person') typeWithoutKeys(page);
    pages.set(target, page);
    page.once('close', () => pages.delete(target));
    expected.get(target)?.(page);
    expected.delete(target);
  });

  const pageOf = (tab: TabId): Page | undefined => pages.get(relay.line(tab)?.target ?? '');

  /** Playwright shows a page once it knows its frames, which a question of the page holds up. */
  const shown = (target: string): Promise<Page> =>
    new Promise((done) => {
      const page = pages.get(target);
      if (page) done(page);
      else expected.set(target, done);
    });

  const connect = async (tab: TabId, owner: Owner): Promise<Page> => {
    const line = await relay.openTab(tab, owner);
    const page = await shown(line.target);
    relay.known(tab);
    await line.whenConnected(async () => {});
    await line.ready();
    await relay.draws(tab).catch(() => {});
    // Playwright has two halves, and the one that scripts see hears of a frame some turns later.
    for (let turn = 0; turn < 100 && page.frames().length < line.frames; turn++)
      await new Promise((next) => setImmediate(next));
    // Playwright finds an element by its reference only in the snapshot it made last.
    if (await line.references.giveBack())
      await page
        .locator('body')
        .ariaSnapshot({ mode: 'ai', timeout: 5_000 })
        .catch(() => {});
    return page;
  };
  const connecting = new Connecting({
    connect,
    // If that does not work, `lost` or `removed` says so.
    again: (tab) =>
      void relay
        .line(tab)
        ?.whenConnected(async () => {})
        .catch(() => {}),
  });
  const stopConnecting = (tab: TabId, why: Error): void => {
    if (connecting.stop(tab, why) && !pageOf(tab)) relay.forget(tab);
  };
  listeners.add((event) => {
    if (event.on === 'removed') stopConnecting(event.tab, new TabGone(event.tab));
    if (event.on === 'lost') stopConnecting(event.tab, Error(event.why));
    if (event.on === 'cut') connecting.cut(event.tab);
  });

  return {
    hello,
    context,
    numbers: relay.numbers,
    downloads,
    quietly,
    until,
    findIn,
    pageOf,
    call: (op, give) => channel.ask(op, give),
    onEvent: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    create: () => front.create(),
    connect: (tab, owner) => connecting.connect(tab, owner),
    letGo: async (tab) => {
      stopConnecting(tab, Error('The tab was let go of while it was being connected.'));
      await (relay.line(tab)?.letGo() ?? channel.ask('detach', { tab }).catch(() => {}));
    },
    close: async (tab) => {
      if (relay.line(tab)) await before(tab, 'close');
      await relay.closeTab(tab);
    },
    tabOf: (page) => relay.tabWith(targetOf(page)),
    asks: (tab) => relay.questions.get(tab) !== undefined,
    takeDialog: (dialog) => {
      const current = dialogs.get(dialog);
      if (!current || !relay.questions.get(current.tab, current.id)) throw Error('This dialog is already closed.');
      dialogs.delete(dialog);
      return current.tab;
    },
    answer: async (tab, question, accept, text) => {
      if (!relay.questions.get(tab, question)) return;
      const params = { accept, ...(text === undefined ? {} : { promptText: text }) };
      await channel.ask('cdp', { tab, method: 'Page.handleJavaScriptDialog', params });
    },
    offer: (tab, question) => relay.offer(tab, question),
    choose: (tab, node) => relay.choose(tab, node),
    hearConsole: async (tab, on) => {
      await relay.line(tab)?.hearConsole(on);
    },
    read: async <T extends Json | object, G extends Json>(
      tab: TabId,
      find: (given: G) => T | Promise<T>,
      given?: G,
      patience?: number,
    ) => {
      const line = relay.line(tab);
      const run = `(${String(find)})(${JSON.stringify(given ?? null)})`;
      return ((await line?.whenConnected(() => line.inEveryFrame(run, patience))) ?? []) as T[];
    },
    openClosed: async (frame, othersMs) => {
      const tab = relay.tabWith(targetOf(frame.page()));
      const line = relay.line(tab);
      if (tab === undefined || !line) return;
      if (await channel.ask('closedParts', { tab, near: frame.url(), othersMs }))
        await line.whenConnected(() => line.openClosed(idOf(frame), othersMs));
    },
    pastWarning: (tab, address) => relay.pastWarning(tab, address),
    wentPast: relay.trust.wentPast,
    knowPast: (tab) => relay.trust.knowPast(tab),
    vouches: (tab) => relay.trust.vouches(tab),
    shown: (tab, text) => relay.line(tab)?.references.show(text),
    callOffInput: (tab) => relay.callOffInput(tab),
    stopLoading: (tab) => relay.stopLoading(tab),
    prints: (until) => relay.prints(until),
    inputSent: (tab) => relay.inputSent(tab),
    beforeClosing: (wait) => void (relay.beforeClosing = wait),
    beforeEach: (wait) => {
      const previous = before;
      before = (tab, method) => previous(tab, method)?.then(() => wait(tab, method)) ?? wait(tab, method);
    },
    enter: async (tab, may) => relay.enter(tab, may),
    downloadStarted: (tab, download) => relay.downloadStarted(tab, download),
    downloadEnded: (guid, complete) => relay.downloadEnded(guid, complete),
    onCdp: (listener) => channel.onEvent((event) => event.on === 'cdp' && listener(event)),
    ownWorld: (tab, session) => {
      const line = relay.line(tab);
      if (session === undefined) return line?.top;
      const world = line?.ownWorld(session);
      return world === undefined ? undefined : { session, world };
    },
    use: async (tab, does) => {
      await relay.line(tab)?.use.now(does);
    },
    does: (tab) => relay.line(tab)?.use.does,
    mark: relay.mark,
    guidOf,
    cdp: (tab, method, params = {}) => {
      const line = relay.line(tab);
      return line ? line.whenConnected(() => line.cdp(method, params)) : channel.ask('cdp', { tab, method, params });
    },
  };
}
