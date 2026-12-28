// Scripts, a person and the imitation of the browser around the core's tabs, and a thin shell between them: what
// src/program does for real. Anything can happen in any order; tabs-judge.ts watches.
import type { BrowserEvent, JsonObject, Op, ToExtension, ToProgram } from '../../../src/shared/channel.ts';
import type { JobId, TabId } from '../../../src/core/names.ts';
import type * as Saving from '../../../src/core/tabs-saved.ts';
import type * as Core from '../../../src/core/tabs.ts';
import { Browser, NO_TAB, SUPPRESSED, type DialogKind, type PageTab } from '../../harness/imitation.ts';
import { pageKey } from '../../../src/program/secret-pages.ts';
import { Broken } from './broken.ts';
import { Judge } from './tabs-judge.ts';

export type TabsCore = Pick<typeof Core, 'step' | 'tabsOf'> & Pick<typeof Saving, 'start' | 'read' | 'write'>;

type Reply = Extract<ToProgram, { reply: number }>;

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const KINDS: readonly DialogKind[] = ['alert', 'confirm', 'prompt', 'beforeunload'];

export class World {
  readonly browser = new Browser();
  readonly judge = new Judge(this.browser);
  now = 1_000_000_000;
  private state: Core.Tabs;
  private readonly core: TabsCore;
  /** Which run of the browser it is, if the program can find that out. */
  private run: Core.BrowserRun | undefined;
  private saved = '';
  private wake: number | undefined;
  private lastAsk = 0;
  private lastJob = 0;
  private lastRequest = 0;
  private heardThrough = 0;
  private lastPage = 0;
  private readonly replies = new Map<number, (reply: Reply) => void>();
  /** Tabs whose questions a script listens to. */
  private readonly listeners = new Set<TabId>();
  /** Where the person went by themselves. Nobody may keep that. */
  private readonly private_ = new Set<string>();
  /** Where the program thinks each tab is. */
  private readonly heard = new Map<TabId, string>();

  constructor(core: TabsCore, knowsBrowser: boolean) {
    this.core = core;
    this.run = knowsBrowser ? { pid: 1, began: 0 } : undefined;
    this.state = this.begin();
  }

  private begin(): Core.Tabs {
    const seen = [...this.browser.tabs.values()].map(({ id, url, ours }) => ({
      tab: id,
      address: url,
      pageKey: pageKey(url),
      agents: ours,
    }));
    for (const { tab, address, agents } of seen) {
      this.judge.heard({ on: 'appeared', tab, address, agents }, this.now);
      const prior = this.judge.tab(tab);
      if (prior.mine || prior.isCopy) prior.address = address;
    }
    const [state, orders] = this.core.start(this.core.read(this.saved), seen, this.now, this.run);
    this.state = state;
    this.wake = undefined;
    for (const order of orders) this.carryOut(order);
    return this.state;
  }

  feed(event: Core.TabEvent): void {
    this.judge.heard(event, this.now);
    if (event.on === 'connected' || event.on === 'went') this.heard.set(event.tab, event.address);
    // A script that has the tab sees where it is.
    if ((event.on === 'went' || event.on === 'popup') && this.judge.holder(event.tab))
      for (const address of [event.address, this.heard.get(event.tab) ?? '']) this.private_.delete(address);
    const heard = 'address' in event ? { ...event, pageKey: pageKey(event.address) } : event;
    const [state, orders] = this.core.step(this.state, heard, this.now);
    this.state = state;
    for (const order of orders) this.carryOut(order);
  }

  private carryOut(order: Core.TabOrder): void {
    this.judge.ordered(order, this.now);
    switch (order.do) {
      case 'connect': {
        const { tab, attempt } = order;
        return this.ask({ op: 'attach', give: { tab, agents: order.agents } }, (reply) => {
          if ('result' in reply) {
            const address = this.browser.ever.get(tab)?.url ?? 'about:blank';
            if (this.judge.holder(tab)) this.private_.delete(address);
            this.feed({ on: 'connected', tab, attempt, address });
          } else
            this.feed({
              on: 'not connected',
              tab,
              attempt,
              exists: !errorOf(reply).startsWith(NO_TAB),
              why: errorOf(reply),
            });
        });
      }
      case 'let go':
        return this.ask({ op: 'detach', give: { tab: order.tab } }, () => this.feed({ on: 'let go', tab: order.tab }));
      case 'close':
        return this.ask({ op: 'close', give: { tab: order.tab } }, (reply) => {
          if ('error' in reply) this.feed({ on: 'not closed', tab: order.tab });
        });
      case 'create':
        return this.ask({ op: 'create', give: {} }, (reply) => {
          const { tab } = resultOf(reply) as unknown as { tab: TabId };
          this.feed({ on: 'created', for: order.for, tab });
        });
      case 'go':
        return this.command(order.tab, 'Page.navigate', { url: order.address }, (reply) => {
          const trouble = 'error' in reply ? errorOf(reply) : (resultOf(reply)['errorText'] as string | undefined);
          this.feed({ on: 'arrived', tab: order.tab, ...(trouble === undefined ? {} : { trouble }) });
        });
      case 'answer':
        return this.command(order.tab, 'Page.handleJavaScriptDialog', { accept: order.yes }, () => {});
      case 'grant':
        // Now a script sees where the tab is, or was when we last heard of it.
        this.private_.delete(this.browser.ever.get(order.tab)?.url ?? '');
        this.private_.delete(this.heard.get(order.tab) ?? '');
        return;
      case 'refuse':
      case 'tell':
        return;
      case 'save':
        this.saved = this.core.write(this.state);
        return this.keepsNothingPrivate(this.saved);
      case 'wake':
        this.wake = order.at;
    }
  }

  private ask(request: Pick<Extract<ToExtension, { op: Op }>, 'op' | 'give'>, then: (reply: Reply) => void): void {
    const id = ++this.lastRequest;
    this.replies.set(id, then);
    this.browser.send({ id, ...request });
  }
  private command(tab: TabId, method: string, params: JsonObject, then: (reply: Reply) => void): void {
    const seen = method === 'Page.handleJavaScriptDialog' ? { heardThrough: this.heardThrough } : {};
    this.ask({ op: 'cdp', give: { tab, method, params, ...seen } }, then);
  }

  deliver(kind: 'replies' | 'events'): boolean {
    const message = this.browser.deliver(kind);
    if (!message) return false;
    if ('reply' in message) {
      this.replies.get(message.reply)?.(message);
      this.replies.delete(message.reply);
    } else if ('event' in message) {
      this.heardThrough = message.event;
      this.event(message.is);
    }
    return true;
  }

  private event(is: BrowserEvent): void {
    if (is.on === 'detached') return this.feed({ on: 'cut', tab: is.tab });
    if (is.on === 'removed') return this.feed({ on: 'removed', tab: is.tab });
    if (is.on === 'popup') return this.feed({ on: 'popup', tab: is.tab, opener: is.opener, address: is.url });
    if (is.on === 'appeared') return this.feed({ on: 'appeared', tab: is.tab, address: is.url, agents: is.agents });
    if (is.on !== 'cdp') return;
    const { tab, method } = is;
    const params = is.params as { [key: string]: never };
    if (method === 'Page.frameNavigated') this.feed({ on: 'went', tab, address: params['frame']!['url'] });
    if (method === 'Page.javascriptDialogClosed') this.feed({ on: 'question closed', tab, yes: params['result']! });
    if (method === 'Page.javascriptDialogOpening') {
      const heard = this.listeners.has(tab);
      this.feed({ on: 'asked', tab, kind: params['type']!, says: params['message']!, heard });
    }
    if (method === 'Log.entryAdded') {
      const text: string = params['entry']!['text'];
      const kind = SUPPRESSED.exec(text)?.[1] as DialogKind;
      this.feed({ on: 'suppressed', tab, kind, says: /question \d+$/.exec(text)?.[0] ?? '' });
    }
  }

  /** Time goes on, and the core is woken when it asked for it. */
  wait(ms: number): void {
    const until = this.now + ms;
    for (let i = 0; this.wake !== undefined && this.wake <= until; i++) {
      if (i > 1000) throw new Broken('it wakes without end');
      this.now = Math.max(this.now, this.wake);
      this.wake = undefined;
      this.feed({ on: 'time' });
    }
    this.now = until;
  }

  /** Some scripts, each with a page of its own. */
  starts(scripts: number, person: boolean): void {
    if (person) this.browser.personOpens(this.address());
    for (let i = 0; i < scripts; i++) this.begins();
    for (const job of this.judge.jobs) this.opens(job);
    this.settle();
    for (const [id] of this.judge.has) this.browser.go(this.browser.tabs.get(id)!, this.address());
    this.settle();
  }

  // ---- scripts

  begins(): void {
    this.feed({ on: 'began', job: `job${++this.lastJob}` as JobId });
  }
  wants(job: JobId, tab: TabId): void {
    this.feed({ on: 'wanted', ask: ++this.lastAsk as Core.AskId, job, tab });
  }
  opens(job: JobId): void {
    this.feed({ on: 'wanted new', ask: ++this.lastAsk as Core.AskId, job });
  }
  ends(job: JobId): void {
    this.feedOver(job);
  }
  private feedOver(job: JobId): void {
    this.feed({ on: 'over', job });
    this.judge.over(job);
  }
  listens(tab: TabId): void {
    if (!this.listeners.delete(tab)) this.listeners.add(tab);
  }
  answers(tab: TabId, yes: boolean): void {
    if (!this.listeners.has(tab)) return;
    this.judge.scriptSaid = true;
    this.feed({ on: 'script answers', tab, yes });
    this.judge.scriptSaid = false;
  }
  address = (): string => `https://${++this.lastPage % 8 ? 'site' : 'nowhere'}/${this.lastPage}`;

  // ---- the person

  personGoes(tab: PageTab): void {
    const url = `https://private/${++this.lastPage}/`;
    if (this.judge.holder(tab.id) === undefined && !tab.question) this.private_.add(url);
    if (!tab.question) this.browser.go(tab, url);
  }
  private keepsNothingPrivate(text: string): void {
    for (const url of this.private_) if (text.includes(url)) throw new Broken(`it keeps where the person went: ${url}`);
  }

  // ---- the end of things

  /** The browser closes its tabs, and after them the connection. */
  private quits(): void {
    this.settle();
    this.browser.quits();
    this.settle();
    this.wait(SECOND);
    this.feed({ on: 'browser ended' });
  }
  programEnds(how: 'update' | 'restart' | 'quit'): void {
    if (how === 'quit') this.quits();
    if (how === 'update') this.browser.programEnds();
    else this.browser.restart();
    if (how !== 'update' && this.run) this.run = { ...this.run, pid: this.run.pid + 1 };
    this.replies.clear();
    this.heardThrough = 0;
    this.listeners.clear();
    this.judge.ended(how === 'update', this.run !== undefined, this.now);
    this.begin();
  }

  /** Everything that is on its way arrives. */
  settle(): void {
    for (let i = 0; ; i++) {
      if (i > 5000) throw new Broken('it never comes to rest');
      this.browser.announce();
      const busy = [this.browser.work(0), this.deliver('replies'), this.deliver('events')];
      if (!busy.includes(true) && !this.browser.unannounced.length) return;
    }
  }

  /** Everything had its turn. What must have happened by now? */
  finish(): void {
    const check = (holds: boolean, promise: string, about?: object) => {
      if (!holds) throw new Broken(`${promise} ${JSON.stringify(about ?? {})}`);
    };
    this.settle();
    // Scripts still run. Nobody waits for ever, whatever the pages do.
    for (let i = 0; i < 5; i++) {
      this.wait(11 * SECOND);
      this.settle();
    }
    check(this.judge.asks.size === 0, 'a request is never answered', [...this.judge.asks.values()]);
    for (const [id] of this.judge.has) {
      const page = this.browser.tabs.get(id);
      const { mine, givenUp, window } = this.judge.tab(id);
      check(!page?.question || !mine || window === undefined, 'a window stands still for ever', page);
      check(!page || page.attached || givenUp, 'a script has a tab that is not connected', page);
    }
    for (const job of this.judge.jobs) this.ends(job);
    this.settle();
    this.wait(61 * SECOND);
    this.settle();
    for (const tab of this.browser.tabs.values()) {
      const record = this.judge.tab(tab.id);
      check(!tab.attached || record.listened, 'an unused tab stays connected', tab);
      check(!tab.question?.announcedAt || !record.mine, 'a page stands still for ever', tab);
      check(!record.secret || this.state.open.get(tab.id)?.secret === true, 'a tab is no longer secret', tab);
    }
    // Something still records in some of them, and says where.
    const left = [...this.state.open].filter(([, { listened }]) => !listened);
    this.keepsNothingPrivate(JSON.stringify([...left, ...this.state.gone, ...this.state.early]));
    this.wait(2 * HOUR);
    this.settle();
    for (const tab of this.browser.tabs.values()) {
      const { mine, keep } = this.judge.tab(tab.id);
      check(!mine || keep[1] > 2 * HOUR, 'an unused tab stays open', tab);
    }
  }
}

function errorOf(reply: Reply): string {
  return 'error' in reply ? reply.error : '';
}
function resultOf(reply: Reply): Record<string, unknown> {
  return 'result' in reply ? (reply.result as Record<string, unknown>) : {};
}

// ---- what can happen

type Move = (world: World, a: number, b: number) => void;
const some = <T>(of: Iterable<T>, pick: number): T | undefined => {
  const all = [...of];
  return all[pick % (all.length || 1)];
};
/** Mostly the newest: that is where things are going on. */
const recent = (world: World, pick: number) => some([...world.browser.tabs.values()].slice(-4), pick);
const its = (world: World, pick: number) => some(world.judge.has, pick);

const work: Move = (world, a) => void world.browser.work(a);
const reply: Move = (world) => void world.deliver('replies');
const event: Move = (world) => void world.deliver('events');
const begin: Move = (world) => world.begins();
const open: Move = (world, a) => {
  const job = some(world.judge.jobs, a);
  if (job) world.opens(job);
};
const want: Move = (world, a, b) => {
  const job = some(world.judge.jobs, a);
  const names = [...world.judge.tabs.keys(), ...world.browser.tabs.keys()].toSorted((x, y) => y - x);
  if (job) world.wants(job, b === 15 ? (999_999 as TabId) : (some(names.slice(0, 8), b) ?? (999_999 as TabId)));
};
const go: Move = (world, a) => {
  const [id] = its(world, a) ?? [];
  const page = id && world.browser.tabs.get(id);
  if (page && !page.question) world.browser.go(page, world.address());
};

/** Each with how often it happens. */
export const MOVES: { readonly [name: string]: readonly [number, Move] } = {
  work: [10, work],
  reply: [10, reply],
  event: [10, event],
  'a script begins': [3, begin],
  'it opens a tab': [4, open],
  'it wants a tab': [6, want],
  'its page goes somewhere': [3, go],
  'it ends': [2, (world, a) => ((job) => job && world.ends(job))(some(world.judge.jobs, a))],
  'it closes a tab': [
    1,
    (world, a) => ((one) => one && world.feed({ on: 'script closes', tab: one[0] }))(its(world, a)),
  ],
  'it listens for questions': [1, (world, a) => ((one) => one && world.listens(one[0]))(its(world, a))],
  'its listener answers': [1, (world, a, b) => ((page) => page && world.answers(page.id, b % 2 > 0))(recent(world, a))],
  'it keeps a tab': [
    1,
    (world, a, b) => {
      const [tab] = its(world, a) ?? [];
      if (tab) world.feed({ on: 'kept', tab, idle: b % 3 ? b * 1000 * SECOND : 'never' });
    },
  ],
  'it records in a tab': [
    1,
    (world, a) => {
      const [tab] = its(world, a) ?? [];
      if (tab) world.feed({ on: 'listened', tab, listened: !world.judge.tab(tab).listened });
    },
  ],
  'it marks a tab secret': [
    1,
    (world, a) => ((one) => one && world.feed({ on: 'marked secret', tab: one[0] }))(its(world, a)),
  ],
  'a page asks': [
    4,
    (world, a, b) => {
      const page = recent(world, a);
      // The browser shows the questions of the tab in front. Others it closes by itself, unless we are connected.
      if (page) world.browser.asks(page, KINDS[b % 4]!, page.attached || !page.ours);
    },
  ],
  'a page opens a window': [
    3,
    (world, a, b) => {
      const page = recent(world, a);
      const early = b % 4 ? undefined : { kind: KINDS[(b >> 2) % 3]!, shown: b < 8 };
      if (page && page.url !== 'about:blank') world.browser.opens(page, world.address(), early);
    },
  ],
  'a window is announced': [3, (world) => world.browser.announce()],
  'the browser cuts a connection': [1, (world, a) => ((page) => page && world.browser.cut(page))(recent(world, a))],
  'the person opens a tab': [
    1,
    (world, a, b) => void world.browser.personOpens(b % 2 ? (recent(world, a)?.url ?? 'https://p') : world.address()),
  ],
  'the person closes a tab': [2, (world, a) => ((page) => page && world.browser.close(page, false))(recent(world, a))],
  'the person goes somewhere': [
    1,
    (world, a) => ((page) => page && !page.ours && world.personGoes(page))(recent(world, a)),
  ],
  'the person types something': [
    1,
    (world, a) => {
      const page = recent(world, a);
      if (page && !page.ours) page.asksToLeave = true;
    },
  ],
  'the person answers': [
    1,
    (world, a, b) => {
      const page = recent(world, a);
      if (page?.question && !page.ours) world.browser.answer(page, b % 2 > 0);
    },
  ],
  'a second passes': [2, (world) => world.wait(SECOND)],
  'six seconds pass': [1, (world) => world.wait(6 * SECOND)],
  'eleven seconds pass': [1, (world) => world.wait(11 * SECOND)],
  'a minute passes': [1, (world) => world.wait(61 * SECOND)],
  'two hours pass': [1, (world) => world.wait(2 * HOUR)],
  'everything arrives': [3, (world) => world.settle()],
  'the browser restarts': [1, (world) => world.programEnds('restart')],
  'the browser quits and starts again': [1, (world) => world.programEnds('quit')],
  'it brings back a tab': [3, (world, a, b) => void world.browser.bringBack(a, b === 0)],
  'the program is replaced': [1, (world) => world.programEnds('update')],
};
