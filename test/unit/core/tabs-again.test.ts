// A browser that is killed in its first seconds has not saved how far it had counted, and the next one gives the same
// numbers. (Measured in Chrome and Vivaldi.) No script may get a tab of the new one by a name from before without having
// been told.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import type { JobId, TabId } from '../../../src/core/names.ts';
import { read, start, write } from '../../../src/core/tabs-saved.ts';
import { step } from '../../../src/core/tabs.ts';
import type { AskId, Purpose, TabEvent, TabOrder, Tabs } from '../../../src/core/tabs.ts';
import type { ToProgram } from '../../../src/shared/channel.ts';
import { Browser } from '../../harness/imitation.ts';
import { howMany, orders } from './play.ts';

const SECOND = 1000;

class World {
  readonly browser = new Browser();
  #state: Tabs;
  #saved = '';
  #now = 1_000_000;
  #run = 1;
  #asks = 0;
  #jobs = 0;
  #requests = 0;
  readonly #replies = new Map<number, (reply: ToProgram) => void>();
  readonly #open = new Map<AskId, TabId | undefined>();
  /** Names that scripts have, and in which run of the browser they last meant the tab that they mean. */
  readonly names = new Map<TabId, number>();

  constructor() {
    this.#state = this.#begins();
  }
  #begins(): Tabs {
    const seen = [...this.browser.tabs.values()].map(({ id, url, ours }) => ({ tab: id, address: url, agents: ours }));
    const [state, all] = start(read(this.#saved), seen, this.#now, { pid: this.#run, began: 0 });
    this.#state = state;
    for (const order of all) this.#carryOut(order);
    return this.#state;
  }
  feed(event: TabEvent): void {
    const [state, all] = step(this.#state, event, this.#now);
    this.#state = state;
    for (const order of all) this.#carryOut(order);
  }

  #carryOut(order: TabOrder): void {
    if (order.do === 'save') this.#saved = write(this.#state);
    if (order.do === 'grant') this.#grants(order.ask, order.tab);
    if (order.do === 'refuse') {
      const { why } = order;
      this.#open.delete(order.ask);
      if (why.is === 'number again') this.#hears(why.tab);
      if (why.is === 'reopened') this.#hears(why.now);
    }
    if (order.do === 'connect') {
      const { tab, attempt } = order;
      this.#sends('attach', { tab, agents: order.agents }, (reply) => {
        const address = this.browser.ever.get(tab)?.url ?? '';
        if ('result' in reply) this.feed({ on: 'connected', tab, attempt, address });
        else this.feed({ on: 'not connected', tab, attempt, exists: this.browser.tabs.has(tab), why: 'no' });
      });
    }
    if (order.do === 'let go')
      this.#sends('detach', { tab: order.tab }, () => this.feed({ on: 'let go', tab: order.tab }));
    if (order.do === 'close') this.#sends('close', { tab: order.tab }, () => {});
    if (order.do === 'create') this.#creates(order.for);
    if (order.do === 'go') {
      const { tab } = order;
      const params = { url: order.address };
      this.#sends('cdp', { tab, method: 'Page.navigate', params }, () => this.feed({ on: 'arrived', tab }));
    }
  }
  #creates(purpose: Purpose): void {
    this.#sends('create', {}, (reply) => {
      const { tab } = ('result' in reply ? reply.result : {}) as { tab: TabId };
      this.feed({ on: 'created', for: purpose, tab });
    });
  }
  #sends(op: 'attach' | 'detach' | 'close' | 'cdp' | 'create', give: object, then: (reply: ToProgram) => void): void {
    const id = ++this.#requests;
    this.#replies.set(id, then);
    this.browser.send({ id, op, give: { ...give } });
  }

  #grants(ask: AskId, tab: TabId): void {
    const wanted = this.#open.get(ask);
    this.#open.delete(ask);
    if (wanted === undefined) assert.ok(!this.names.has(tab), `a new tab has the name of an old one: ${tab}`);
    else assert.equal(this.names.get(tab) ?? this.#run, this.#run, `an old name got a tab: ${tab}`);
    this.#hears(tab);
  }
  /** A script knows the tab by this name now. Nothing is written down about the person's tabs, not even that they were used,
   *  so nobody can be told of those. */
  #hears(tab: TabId): void {
    if (this.#state.open.get(tab)?.of === 'agents') this.names.set(tab, this.#run);
    else this.names.delete(tab);
  }

  script(wants?: TabId): void {
    const job = `job${++this.#jobs}` as JobId;
    const ask = ++this.#asks as AskId;
    this.#open.set(ask, wants);
    this.feed({ on: 'began', job });
    this.feed(wants === undefined ? { on: 'wanted new', ask, job } : { on: 'wanted', ask, job, tab: wants });
    this.settles();
    assert.equal(this.#open.size, 0, `a script waits for ever for ${wants}`);
    // Each works at a page of its own.
    const [tab] = [...this.#state.open].find(([, { user }]) => user.is === 'job' && user.job === job) ?? [];
    const page = tab && this.browser.tabs.get(tab);
    if (page && page.url === 'about:blank') this.browser.go(page, `https://site/${job}`);
    this.settles();
    this.feed({ on: 'over', job });
    this.settles();
  }
  restarts(countsAgain: boolean): void {
    this.browser.restart(countsAgain);
    this.#run += 1;
    this.#replies.clear();
    this.#begins();
  }
  isUpdated(): void {
    this.browser.programEnds();
    this.#replies.clear();
    this.#begins();
  }
  passes(ms: number): void {
    this.#now += ms;
    this.feed({ on: 'time' });
    this.settles();
  }

  settles(): void {
    for (let i = 0; i < 500; i++) {
      this.browser.announce();
      const busy = [this.browser.work(0), this.#delivers('replies'), this.#delivers('events')];
      if (!busy.includes(true) && !this.browser.unannounced.length) return;
    }
    assert.fail('it never comes to rest');
  }
  #delivers(kind: 'replies' | 'events'): boolean {
    const message = this.browser.deliver(kind);
    if (!message) return false;
    if ('reply' in message) this.#replies.get(message.reply)?.(message);
    if (!('event' in message)) return true;
    const { is } = message;
    if (is.on === 'removed') this.feed({ on: 'removed', tab: is.tab });
    if (is.on === 'popup') this.feed({ on: 'popup', tab: is.tab, opener: is.opener, address: is.url });
    if (is.on === 'appeared') this.feed({ on: 'appeared', tab: is.tab, address: is.url, agents: is.agents });
    if (is.on === 'cdp' && is.method === 'Page.frameNavigated') {
      const { url } = is.params['frame'] as { url: string };
      this.feed({ on: 'went', tab: is.tab, address: url });
    }
    return true;
  }
}

const some = <T>(all: Iterable<T>, pick: number): T | undefined => [...all].toReversed()[pick];
const moves: Record<string, readonly [number, (world: World, a: number) => void]> = {
  'a script opens a tab': [4, (world) => world.script()],
  'a script uses a name': [6, (world, a) => ((name) => name && world.script(name))(some(world.names.keys(), a))],
  'a page opens a window': [
    1,
    (world, a) => {
      const page = some(world.browser.tabs.values(), a);
      if (page?.ours) world.browser.opens(page, `https://window/${page.id}`);
      world.settles();
    },
  ],
  'the person opens a tab': [1, (world) => void world.browser.personOpens('https://person')],
  'the person closes a tab': [
    1,
    (world, a) => ((page) => page && world.browser.close(page, false))(some(world.browser.tabs.values(), a)),
  ],
  'the browser is killed at its start': [3, (world) => world.restarts(true)],
  'the browser is killed later': [1, (world) => world.restarts(false)],
  'it brings back a tab': [6, (world, a) => void world.browser.bringBack(a)],
  'the program is updated': [1, (world) => world.isUpdated()],
  'some seconds pass': [1, (world) => world.passes(12 * SECOND)],
};

void test('no script gets a tab by a name from before the browser counted again, unless one was told', () =>
  fc.assert(
    fc.property(orders(moves, 30), (order) => {
      const world = new World();
      for (const [name, a] of order) moves[name]?.[1](world, a);
      world.settles();
    }),
    howMany(3000),
  ));
