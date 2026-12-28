// Carries out what the core decides about tabs, and tells it what came of that and what the browser reports.
import type { Page } from 'playwright-core';
import { step } from '../../core/tabs.ts';
import type { AskId, Purpose, Refusal, TabEvent as CoreEvent, TabFact, TabOrder, Tabs } from '../../core/tabs.ts';
import { withoutLogin } from '../../shared/login-in-address.ts';
import type { JobId, TabId } from '../../shared/names.ts';
import type { Browser, Owner, TabEvent } from '../browser.ts';
import { TabGone } from '../channel.ts';
import { pageKey } from '../secret-pages.ts';
import type { Windows } from '../seams.ts';
import { Alarm, Core } from './queue.ts';
import type { Queue } from './queue.ts';

export interface Around {
  readonly browser: Browser;
  readonly queue: Queue;
  readonly windows: Windows;
  settled(page: Page): Promise<void>;
  save(state: Tabs): void;
  tell(job: JobId, fact: TabFact): void;
  answers(tab: TabId): boolean;
  hears(tab: TabId): boolean;
  got(job: JobId, tab: TabId): void;
  opening(job: JobId, work: Promise<void>, again?: string): void;
}

export class Refused extends Error {
  readonly why: Refusal;
  constructor(why: Refusal) {
    super(why.is);
    this.why = why;
  }
}

const why = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export class TabShell {
  readonly #around: Around;
  readonly #core: Core<Tabs, CoreEvent, TabOrder>;
  readonly #alarm = new Alarm(() => this.#core.send({ on: 'time' }));
  readonly #asks = new Map<AskId, PromiseWithResolvers<TabId>>();
  readonly #questions = new Map<TabId, { id: number; close: PromiseWithResolvers<void> | undefined }>();
  readonly #guarded = new Map<TabId, Promise<void>>();
  readonly #connecting = new Map<TabId, Promise<void>>();
  readonly #closing = new Map<TabId, PromiseWithResolvers<void>>();
  readonly #answered = new Map<TabId, PromiseWithResolvers<void>>();
  #count = 0;

  constructor(around: Around, [state, orders]: readonly [Tabs, readonly TabOrder[]]) {
    this.#around = around;
    this.#core = new Core(around.queue, state, step, (order) => this.#carryOut(order));
    around.browser.onEvent((event) => this.#hear(event));
    around.queue.add(() => this.#core.carryOut(orders));
  }

  get state(): Tabs {
    return this.#core.state;
  }
  send(event: CoreEvent): void {
    this.#core.send(event);
  }

  async use(job: JobId, tab: TabId): Promise<Page> {
    return this.#page(await this.#ask((ask) => ({ on: 'wanted', ask, job, tab })));
  }
  async make(job: JobId): Promise<Page> {
    return this.#page(await this.#ask((ask) => ({ on: 'wanted new', ask, job })));
  }

  #ask(event: (ask: AskId) => CoreEvent): Promise<TabId> {
    const ask = ++this.#count as AskId;
    const asked = Promise.withResolvers<TabId>();
    this.#asks.set(ask, asked);
    this.#core.send(event(ask));
    return asked.promise;
  }
  #page(tab: TabId): Page {
    const page = this.#around.browser.pageOf(tab);
    if (!page) throw new TabGone(tab);
    return page;
  }

  ready(tab: TabId): Promise<void> | undefined {
    return this.#connecting.get(tab);
  }
  isFor(job: JobId, tab: TabId): boolean {
    const { making, open } = this.state;
    const user = open.get(tab)?.user;
    if (user?.is === 'tabctl') return user.for.is === 'new' && making.get(user.for.ask) === job;
    return user?.is === 'job' && user.job === job;
  }

  close(tab: TabId): Promise<void> {
    const closed = this.#closing.get(tab) ?? Promise.withResolvers<void>();
    this.#closing.set(tab, closed);
    this.#core.send({ on: 'script closes', tab });
    return closed.promise;
  }

  answer(tab: TabId, yes: boolean, text?: string): Promise<void> {
    const answered = Promise.withResolvers<void>();
    this.#answered.set(tab, answered);
    this.#core.send({ on: 'script answers', tab, yes, ...(text !== undefined && { text }) });
    return answered.promise;
  }

  over(job: JobId): void {
    const { windows } = this.#around;
    for (const [tab, { user }] of this.state.open)
      if (user.is === 'job' && user.job === job && this.#guarded.delete(tab)) void windows.end(tab).catch(() => {});
    this.#core.send({ on: 'over', job });
  }

  #guard(tab: TabId, owner: Owner): Promise<void> {
    const guarded = this.#guarded.get(tab) ?? this.#around.windows.begin(tab, owner);
    this.#guarded.set(tab, guarded);
    return guarded;
  }

  #carryOut(order: TabOrder): void {
    const { browser } = this.#around;
    switch (order.do) {
      case 'connect': {
        const connecting = this.#connect(order).finally(() => {
          if (this.#connecting.get(order.tab) === connecting) this.#connecting.delete(order.tab);
        });
        this.#connecting.set(order.tab, connecting);
        return this.#window(order.tab, connecting);
      }
      case 'let go':
        this.#guarded.delete(order.tab);
        return void browser.letGo(order.tab).finally(() => this.#core.send({ on: 'let go', tab: order.tab }));
      case 'close':
        return void browser.close(order.tab).catch((error: unknown) => {
          this.#closing.get(order.tab)?.reject(error);
          this.#closing.delete(order.tab);
          this.#core.send({ on: 'not closed', tab: order.tab });
        });
      case 'create':
        return this.#window(order.for, this.#create(order.for));
      case 'go':
        return this.#window(order.tab, this.#go(order.tab, order.address));
      case 'answer':
        return this.#answer(order);
      case 'grant':
        return void this.#grant(order.ask, order.tab);
      case 'refuse':
        this.#asks.get(order.ask)?.reject(new Refused(order.why));
        return void this.#asks.delete(order.ask);
      case 'tell':
        return this.#around.tell(order.job, order.fact);
      case 'save':
        return this.#around.save(this.state);
      case 'wake':
        return this.#alarm.set(order.at);
    }
  }

  #window(forWhom: Purpose | TabId, work: Promise<void>): void {
    if (typeof forWhom === 'number') {
      const tab = this.state.open.get(forWhom);
      if (!tab) return;
      const { user, link } = tab;
      if (user.is === 'job' && link.is === 'connecting' && link.window === 'silent')
        return this.#around.opening(user.job, work);
      if (user.is !== 'tabctl') return;
      forWhom = user.for;
    }
    if (forWhom.is === 'window') this.#around.opening(forWhom.job, work, forWhom.address);
  }

  async #connect({ tab, agents, attempt }: TabOrder & { do: 'connect' }): Promise<void> {
    const owner = agents ? 'agents' : 'person';
    try {
      const page = await this.#around.browser.connect(tab, owner);
      this.#guarded.delete(tab);
      await this.#guard(tab, owner);
      this.#core.send({ on: 'connected', tab, attempt, ...this.#addressOf(tab, page.url()) });
    } catch (error) {
      const exists = !(error instanceof TabGone);
      this.#core.send({ on: 'not connected', tab, attempt, exists, why: why(error) });
    }
  }

  async #grant(ask: AskId, tab: TabId): Promise<void> {
    const { of = 'person', user } = this.state.open.get(tab) ?? {};
    if (user?.is === 'job') this.#around.got(user.job, tab);
    await this.#guard(tab, of).catch(() => {});
    this.#asks.get(ask)?.resolve(tab);
    this.#asks.delete(ask);
  }

  async #create(purpose: Purpose): Promise<void> {
    try {
      this.#core.send({ on: 'created', for: purpose, tab: await this.#around.browser.create() });
    } catch (error) {
      this.#core.send({ on: 'not created', for: purpose, why: why(error) });
    }
  }

  async #go(tab: TabId, address: string): Promise<void> {
    let trouble: string | undefined;
    try {
      const page = this.#page(tab);
      await page.goto(address, { waitUntil: 'commit' });
      await this.#around.settled(page);
    } catch (error) {
      trouble = why(error);
    }
    this.#core.send({ on: 'arrived', tab, ...(trouble !== undefined && { trouble }) });
  }

  #answer({ tab, yes, text }: TabOrder & { do: 'answer' }): void {
    const question = this.#questions.get(tab);
    // Whoever was faster is told of by the browser. If the tab is gone, that too.
    if (question !== undefined) void this.#around.browser.answer(tab, question.id, yes, text).catch(() => {});
  }

  /** Of a tab marked secret not more than was known before: the core's addresses are told and saved. */
  #addressOf(tab: TabId, whole: string) {
    const address = withoutLogin(whole);
    const known = this.state.open.get(tab);
    const key = pageKey(address);
    if (!known?.secret || !URL.canParse(address)) return { address, pageKey: key };
    const { origin, pathname } = new URL(address);
    // Mostly only its end changes, where a new key can be too.
    return { address: known.address.startsWith(origin + pathname) ? known.address : `${origin}/`, pageKey: key };
  }

  #hear(event: TabEvent): void {
    // oxlint-disable-next-line typescript/switch-exhaustiveness-check -- the others are for windows, files and reports
    switch (event.on) {
      case 'popup':
        return this.#opened(event.tab, event.opener, event.url);
      case 'appeared':
        return this.#core.send({
          on: 'appeared',
          tab: event.tab,
          ...this.#addressOf(event.tab, event.url),
          agents: event.agents,
        });
      case 'removed':
        this.#questions.delete(event.tab);
        this.#guarded.delete(event.tab);
        settle(this.#answered, event.tab);
        settle(this.#closing, event.tab);
        return this.#core.send({ on: 'removed', tab: event.tab });
      case 'cut':
      case 'lost':
        this.#guarded.delete(event.tab);
        return this.#core.send({ on: 'cut', tab: event.tab });
      case 'went':
        return this.#core.send({ on: 'went', tab: event.tab, ...this.#addressOf(event.tab, event.url) });
      case 'question': {
        const { id, kind, message } = event.question;
        const close = kind === 'beforeunload' ? this.#closing.get(event.tab) : undefined;
        this.#questions.set(event.tab, { id, close });
        const does = this.#around.browser.does(event.tab);
        // The person's to answer, also when a script listens. It is reported again when one acts there before they did.
        if (does === 'reads' || does === 'nothing') return;
        this.#core.send({ on: 'asked', tab: event.tab, kind, says: message, heard: this.#around.answers(event.tab) });
        if (this.#around.hears(event.tab)) this.#around.browser.offer(event.tab, id);
        return;
      }
      case 'answered': {
        const question = this.#questions.get(event.tab);
        if (question?.id !== event.question) return;
        if (!event.accepted && question.close === this.#closing.get(event.tab)) settle(this.#closing, event.tab);
        this.#questions.delete(event.tab);
        settle(this.#answered, event.tab);
        return this.#core.send({ on: 'question closed', tab: event.tab, yes: event.accepted });
      }
      case 'suppressed':
        return this.#core.send({ on: 'suppressed', tab: event.tab, kind: event.kind, says: '' });
    }
  }

  #opened(tab: TabId, opener: TabId, address: string): void {
    this.#core.send({ on: 'popup', tab, opener, address: withoutLogin(address), pageKey: pageKey(address) });
    this.#around.queue.add(() => {
      const { open, gone } = this.state;
      const user = open.get(tab)?.user;
      const job = user?.is === 'job' ? user.job : gone.get(tab)?.job;
      if (job !== undefined) this.#around.got(job, tab);
    });
  }
}

function settle(waiting: Map<TabId, PromiseWithResolvers<void>>, tab: TabId): void {
  waiting.get(tab)?.resolve();
  waiting.delete(tab);
}
