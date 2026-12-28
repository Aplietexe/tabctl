// What stands between a script and its page: what of it is called off, and what the script is told.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import type { Browser, TabEvent } from '../../../src/program/browser.ts';
import type { Requests } from '../../../src/program/pages.ts';
import { Hindered } from '../../../src/program/report/hindered.ts';
import { tellNewTabs } from '../../../src/program/report/new-tabs.ts';
import { CalledOff } from '../../../src/program/scripts/called-off.ts';
import { Script } from '../../../src/program/scripts/script.ts';
import { Name } from '../../../src/shared/answer.ts';
import type { Fact } from '../../../src/shared/facts.ts';
import type { JobId, TabId } from '../../../src/shared/names.ts';

const tab = 7 as TabId;
const other = 8 as TabId;
const URL_THERE = 'https://broken.example/shop';

function setUp() {
  const listeners: ((event: TabEvent) => void)[] = [];
  const pages = new Map<TabId, { address: string; closed: boolean }>();
  const users = new Map<TabId, Script>();
  /** Tabs where nobody waits any more for what has not gone out yet. */
  const unsent: TabId[] = [];
  /** Tabs where what has not come yet was stopped. */
  const stopped: TabId[] = [];
  /** What the tab shows. */
  let document = {};
  const requests = { documentOf: () => document as ReturnType<Requests['documentOf']> };
  const soon: TabEvent[] = [];
  const page = {} as Page;
  const arrived: { address: string; status: number | undefined; says: string; unreadable?: boolean } = {
    address: 'https://a.example/there',
    status: 200,
    says: '',
  };
  const pageOf = (id: TabId) => {
    const known = pages.get(id);
    return known && { url: () => known.address, isClosed: () => known.closed };
  };
  /** Tabs that are on their way to a page. */
  const loading = new Set<TabId>();
  const context = new EventEmitter();
  /** The person was asked something, and no script acts there. */
  const theirs = new Set<TabId>();
  const browser = {
    context,
    asks: (id: TabId) => theirs.has(id),
    does: () => 'reads',
    onEvent: (listener: (event: TabEvent) => void) => {
      listeners.push(listener);
      return () => listeners.splice(listeners.indexOf(listener), 1);
    },
    tabOf: () => tab,
    pageOf,
    until: <T>(_: AbortSignal, run: () => T): T => run(),
    callOffInput: (id: TabId) => void unsent.push(id),
    stopLoading: async (id: TabId) => void stopped.push(id),
    read: async () => {
      if (arrived.unreadable) throw new Error('the page went on');
      return [arrived];
    },
    /** Whatever the browser had to say comes before its next answer. */
    call: async () => {
      for (const event of soon.splice(0)) listeners.forEach((listener) => listener(event));
      return [...loading].map((id) => ({ id, complete: false }));
    },
  } as unknown as Browser;
  const facts: Fact[] = [];
  /** Pages that a page opened, each with that one. */
  const opened: unknown[][] = [];
  const later: (() => Fact | undefined)[] = [];
  const script: Script = {
    stopped: new AbortController().signal,
    secretTabs: new Set<TabId>(),
    unfinished: new Set<Promise<unknown>>(),
    allFinished: () => Script.prototype.allFinished.call(script),
    tell: (fact: Fact) => facts.push(fact),
    tellLater: (fact: () => Fact | undefined) => later.push(fact),
  } as unknown as Script;
  const names = () => ({
    tab: (id: TabId) => Name.tab('here/chrome', id),
    job: (id: JobId) => Name.job('here/chrome', id),
  });
  return {
    browser,
    requests,
    stopped,
    getsPage: () => (document = {}),
    /** A script that goes on. */
    runs: new AbortController().signal,
    page,
    arrived,
    pages,
    script,
    unsent,
    theirs,
    users,
    loading,
    context,
    opened,
    around: {
      browser,
      names,
      userOf: (id: TabId) => users.get(id),
      opened: (_: Script, ...which: Page[]) => void opened.push(which),
    },
    happens: (event: TabEvent) => [...listeners].forEach((listener) => listener(event)),
    soon,
    /** Everything the answer would say now. */
    told: () => [...facts, ...later.flatMap((fact) => fact() ?? [])],
  };
}
const never = new Promise<never>(() => {});
const back = { on: 'back', tab, url: URL_THERE, error: 'net::ERR_CERT_DATE_INVALID', why: 'certificate' } as const;

void describe('what is called off', () => {
  void test('a tab that takes no input: the click, not what only reads', async () => {
    const { browser, requests, runs, page, happens } = setUp();
    const calls = new CalledOff(browser, requests);
    const click = calls.during(runs, page, 'acts', () => never);
    const text = Promise.withResolvers<string>();
    const read = calls.during(runs, page, 'other', () => text.promise);
    happens({ on: 'noInput', tab, why: 'asleep' });
    await assert.rejects(click, /Nothing was clicked or typed/);
    text.resolve('text');
    assert.equal(await read, 'text');
  });

  void test(
    'a text of which a key got lost: the call that types it ends, or Playwright types it all again',
    { timeout: 5_000 },
    async () => {
      const { browser, requests, runs, page, happens } = setUp();
      const calls = new CalledOff(browser, requests);
      const clicked = Promise.withResolvers<string>();
      const click = calls.during(runs, page, 'acts', () => clicked.promise);
      const types = calls.during(runs, page, 'types', () => never);
      happens({ on: 'keyLost', tab });
      await assert.rejects(types, /Not all of it was typed.*See what is there/);
      // It waits for its button, and needs no keyboard.
      clicked.resolve('clicked');
      assert.equal(await click, 'clicked');
    },
  );

  void test('a warning: everything in that tab and in no other, and the script goes on when the tab is back', async () => {
    const { browser, requests, runs, page, happens } = setUp();
    const calls = new CalledOff(browser, requests);
    let over = false;
    const read = calls
      .during(runs, page, 'other', () => never)
      .catch((error: unknown) => {
        over = true;
        return error;
      });
    happens({ on: 'warned', tab: other, url: URL_THERE, error: 'net::ERR_CERT_DATE_INVALID' });
    await new Promise((later) => setImmediate(later));
    assert.equal(over, false);
    happens({ on: 'warned', tab, url: URL_THERE, error: 'net::ERR_CERT_DATE_INVALID' });
    const next = calls.during(runs, page, 'other', () => never).catch((error: unknown) => error);
    await new Promise((later) => setImmediate(later));
    assert.equal(over, false);
    happens({ ...back, asBefore: true });
    for (const error of await Promise.all([read, next])) assert.match(String(error), /shows a warning instead of/);
    assert.equal(await calls.during(runs, page, 'other', () => Promise.resolve('text')), 'text');
  });

  void test('a click whose time is up: what of it still waits, unless another click of the script waits there too', async () => {
    const { browser, requests, runs, page, unsent } = setUp();
    const calls = new CalledOff(browser, requests);
    const late = (): Promise<never> => Promise.reject(new Error('Timeout 10000ms exceeded.'));
    const other = Promise.withResolvers<void>();
    const second = calls.during(runs, page, 'acts', () => other.promise);
    await assert.rejects(calls.during(runs, page, 'acts', late), /Timeout/);
    assert.deepEqual(unsent, []);
    other.resolve();
    await second;
    await assert.rejects(calls.during(runs, page, 'other', late), /Timeout/);
    assert.deepEqual(unsent, [], 'it only read');
    await assert.rejects(calls.during(runs, page, 'acts', late), /Timeout/);
    assert.deepEqual(unsent, [tab]);
  });

  void test('code in a page whose connection was cut: that, and no guess about a navigation', async () => {
    const { browser, requests, runs, page, soon } = setUp();
    const calls = new CalledOff(browser, requests);
    const guess = 'page.evaluate: Execution context was destroyed, most likely because of a navigation.';
    const run = async (cut: TabId): Promise<Error> => {
      soon.push({ on: 'cut', tab: cut });
      const run = (): Promise<never> => Promise.reject(new Error(guess));
      return calls.during(runs, page, 'other', run).catch((error: Error) => error);
    };
    const { message, stack = '' } = await run(tab);
    for (const text of [message, stack]) {
      assert.match(text, /page\.evaluate: The browser cut the connection to this tab/);
      assert.doesNotMatch(text, /navigation/);
    }
    assert.equal((await run(other)).message, guess);
  });

  void test('the end of a script: what it does, and a page that is only on its way', async () => {
    const { browser, requests, stopped, unsent, page, getsPage } = setUp();
    const calls = new CalledOff(browser, requests);
    const script = new AbortController();
    const ended = new Error('ended');
    const going = [
      calls.during(script.signal, page, 'acts', () => never),
      calls.during(script.signal, page, 'other', () => never),
    ];
    const comes = calls.during(script.signal, page, 'loads', () => never);
    getsPage();
    const onItsWay = calls.during(script.signal, page, 'loads', () => never);
    script.abort(ended);
    for (const one of [...going, comes, onItsWay]) await assert.rejects(one, ended);
    assert.deepEqual([stopped, unsent], [[tab], [tab]]);
  });

  void test('a question that is for the person: what reads the page, after a while, and not what waits', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const when of ['before', 'meanwhile']) {
      const { browser, requests, runs, page, theirs, happens } = setUp();
      const calls = new CalledOff(browser, requests);
      if (when === 'before') theirs.add(tab);
      const read = calls.during(runs, page, 'reads', () => never);
      const text = Promise.withResolvers<string>();
      const waits = calls.during(runs, page, 'other', () => text.promise);
      theirs.add(tab);
      const question = { id: 1, kind: 'confirm', message: 'Sure?', suggested: '' } as const;
      if (when === 'meanwhile') happens({ on: 'question', tab, question });
      const failed = assert.rejects(read, /theirs to give/, when);
      t.mock.timers.tick(3_000);
      await failed;
      text.resolve('text');
      assert.equal(await waits, 'text');
    }
    const { browser, requests, runs, page, theirs } = setUp();
    const text = Promise.withResolvers<string>();
    theirs.add(tab);
    const read = new CalledOff(browser, requests).during(runs, page, 'reads', () => text.promise);
    theirs.delete(tab);
    t.mock.timers.tick(3_000);
    text.resolve('text');
    assert.equal(await read, 'text', 'they answered in time');
  });

  void test('what Playwright gives at once stays as it is', () => {
    const { browser, requests, runs, page } = setUp();
    assert.equal(
      new CalledOff(browser, requests).during(runs, page, 'other', () => 'address'),
      'address',
    );
  });
});

void describe('what the script is told', () => {
  const asks = { on: 'asksPassword', tab, proxy: null } as const;

  void test('of a server that asks: once, however many pictures the page wants from it', () => {
    const { around, script, users, happens, told } = setUp();
    new Hindered({ ...around, needsLogin: () => true });
    users.set(tab, script);
    for (const path of ['page', 'one.png', 'two.png']) happens({ ...asks, url: `https://a.example/${path}` });
    happens({ ...asks, url: 'https://b.example/' });
    assert.deepEqual(
      told().map((fact) => 'address' in fact && fact.address),
      ['https://a.example/page', 'https://b.example/'],
    );
  });

  void test('of what happened before the tab was its own, and not of what happened in a tab that is gone', () => {
    const { around, script, happens, told } = setUp();
    const hindered = new Hindered({ ...around, needsLogin: () => true });
    happens({ ...back, asBefore: false });
    happens({ ...back, tab: other, asBefore: false });
    happens({ on: 'removed', tab: other });
    hindered.got(script, tab);
    hindered.got(script, other);
    hindered.got(script, tab);
    assert.deepEqual(
      told().map(({ is }) => is),
      ['warning'],
    );
  });

  void test('of a proxy that asks only if nobody has answered it by the end', () => {
    for (const needsLogin of [true, false]) {
      const { around, script, users, happens, told } = setUp();
      new Hindered({ ...around, needsLogin: () => needsLogin });
      users.set(tab, script);
      happens({ ...asks, url: 'https://a.example/', proxy: 'proxy.example:80' });
      assert.equal(told().length, needsLogin ? 1 : 0);
    }
  });

  void test('of tabs that its page opened, with the address they show at the end, unless they are closed or secret', () => {
    const { around, script, users, pages, happens, told } = setUp();
    tellNewTabs(around);
    users.set(tab, script);
    const open = (id: number, address: string) => {
      const opened = id as TabId;
      pages.set(opened, { address: 'about:blank', closed: false });
      happens({ on: 'popup', tab: opened, opener: tab, url: 'about:blank', attached: true });
      pages.set(opened, { address, closed: false });
      return opened;
    };
    open(11, 'https://a.example/there');
    pages.set(open(12, 'https://a.example/closed'), { address: '', closed: true });
    script.secretTabs.add(open(13, 'https://a.example/secret'));
    happens({ on: 'popup', tab: 14 as TabId, opener: other, url: 'https://a.example/of-nobody', attached: true });
    assert.deepEqual(
      told().map((fact) => 'address' in fact && fact.address),
      ['https://a.example/there'],
    );
  });

  void test('a warning in a tab of the script: the answer waits until it is back, but not for ever', async (context) => {
    const { around, script, users, happens } = setUp();
    const hindered = new Hindered({ ...around, needsLogin: () => true });
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const warned = { on: 'warned', tab, url: URL_THERE, error: 'net::ERR_CERT_DATE_INVALID' } as const;
    const isOver = async (): Promise<boolean> => {
      const { size } = script.unfinished;
      const over = Promise.all(script.unfinished).then(() => true);
      const soon = new Promise<boolean>((later) => setImmediate(() => later(false)));
      return size === 0 || Promise.race([over, soon]);
    };
    users.set(tab, script);
    happens(warned);
    assert.equal(await isOver(), false);
    happens({ ...back, asBefore: true });
    assert.equal(await isOver(), true);

    // one that the script before left like that
    users.clear();
    script.unfinished.clear();
    happens(warned);
    assert.equal(script.unfinished.size, 0);
    hindered.got(script, tab);
    assert.equal(await isOver(), false);
    context.mock.timers.tick(10_000);
    assert.equal(await isOver(), true);

    script.unfinished.clear();
    happens({ on: 'removed', tab });
    hindered.got(script, tab);
    assert.equal(await isOver(), true, 'it is closed');
  });

  void test('a tab that opened just now: the answer waits for its page, and says so if that does not come', async () => {
    const { around, script, users, pages, happens, told } = setUp();
    tellNewTabs(around);
    users.set(tab, script);
    const [opened, address] = [11 as TabId, 'https://a.example/there'];
    pages.set(opened, { address: 'about:blank', closed: false });
    const itsPage: Record<string, TabEvent> = {
      'its page': { on: 'went', tab: opened, url: address },
      'a warning': { on: 'warned', tab: opened, url: address, error: 'net::ERR_CERT_DATE_INVALID' },
      'its end': { on: 'removed', tab: opened },
    };
    for (const [what, event] of Object.entries(itsPage)) {
      script.unfinished.clear();
      happens({ on: 'popup', tab: opened, opener: tab, url: address, attached: true });
      const [waits] = script.unfinished;
      let isOver = false;
      void waits?.then(() => (isOver = true));
      happens({ on: 'went', tab: other, url: address });
      happens({ on: 'went', tab: opened, url: 'about:blank' });
      await new Promise(setImmediate);
      assert.equal(isOver, false, `${what}: too early`);
      happens(event);
      await waits;
    }
    assert.partialDeepStrictEqual(told()[0], { address, isThere: false });
    pages.set(opened, { address, closed: false });
    assert.partialDeepStrictEqual(told()[0], { address, isThere: true });
  });

  void test('what the server said to the first request of a new tab', async (context) => {
    const { around, script, users, pages, arrived, happens, told } = setUp();
    tellNewTabs(around);
    users.set(tab, script);
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const url = 'https://a.example/save';
    const went: TabEvent = { on: 'went', tab: other, url };
    const lost = { on: 'refused', tab: other, url } as const;
    const answer = { status: 500, disposition: '', type: '' };
    const after = async (...events: TabEvent[]) => {
      told().length = 0;
      script.unfinished.clear();
      pages.set(other, { address: url, closed: false });
      happens({ on: 'popup', tab: other, opener: tab, url, attached: true });
      for (const event of events) happens(event);
      await new Promise(setImmediate);
      context.mock.timers.tick(4_000);
      await Promise.all(script.unfinished);
      const last = told().at(-1);
      return last?.about === 'page' ? last : undefined;
    };
    assert.equal(await after(went), undefined);
    Object.assign(arrived, { address: url, status: 409, says: 'Draft conflict' });
    const request = { method: undefined, url };
    assert.partialDeepStrictEqual(await after(went), {
      is: 'refused by server',
      request,
      status: 409,
      says: 'Draft conflict',
      closed: false,
    });
    const refused = { ...lost, error: 'net::ERR_HTTP_RESPONSE_CODE_FAILURE', answer };
    assert.partialDeepStrictEqual(await after(refused), { is: 'refused by server', request, status: 500 });
    const nobody = { ...lost, error: 'net::ERR_CONNECTION_REFUSED' };
    assert.partialDeepStrictEqual(await after(nobody), { is: 'request failed', request, arrived: 'no' });
    const cut = { ...lost, error: 'net::ERR_EMPTY_RESPONSE' };
    assert.partialDeepStrictEqual(await after(cut), { is: 'request failed', arrived: 'maybe' });
    // What the browser's own page for an error says is not from the server.
    Object.assign(arrived, { address: 'chrome-error://chromewebdata/', status: 500, says: "This page isn't working" });
    for (const events of [
      [went, refused],
      [refused, went],
    ])
      assert.partialDeepStrictEqual(await after(...events), { is: 'refused by server', request, says: '' });
    // One that cannot be read: it went on meanwhile, or the computer is slow.
    arrived.unreadable = true;
    assert.equal(await after(went), undefined);
    assert.partialDeepStrictEqual(told().at(-1), { is: 'new tab', isThere: true, isKnown: false });
    arrived.unreadable = false;
    // A download, and a warning that is told by itself.
    assert.equal(await after({ ...lost, error: 'net::ERR_ABORTED' }), undefined);
    const error = 'net::ERR_CERT_DATE_INVALID';
    assert.equal(await after({ ...lost, error }, { on: 'warned', tab: other, url, error }), undefined);
  });

  void test('of a tab that a secret page opened nothing is told, also if it was closed before the script had it', async () => {
    const { around, script, users, pages, arrived, happens, told } = setUp();
    tellNewTabs(around);
    users.set(tab, script);
    script.secretTabs.add(tab);
    const url = 'https://a.example/save?key=1';
    Object.assign(arrived, { address: url, status: 409, says: 'Key 1 is new' });
    for (const closed of [false, true]) {
      pages.set(other, { address: url, closed });
      happens({ on: 'popup', tab: other, opener: tab, url, attached: true });
      happens({ on: 'went', tab: other, url });
      await Promise.all(script.unfinished);
      assert.deepEqual(told(), []);
    }
  });

  void test('a tab that was opened blank and is sent on is waited for, and what the server said to that is told', async () => {
    const { around, script, users, pages, arrived, loading, happens, told } = setUp();
    tellNewTabs(around);
    users.set(tab, script);
    const url = 'https://a.example/receipt';
    Object.assign(arrived, { address: url, status: 409, says: 'No seats left' });
    happens({ on: 'opening', tab });
    const over = script.allFinished();
    const early = () => new Promise((later) => setImmediate(later, 'waits'));
    happens({ on: 'popup', tab: 22 as TabId, opener: other, url: 'about:blank', attached: true });
    assert.equal(await Promise.race([over, early()]), 'waits');
    pages.set(other, { address: 'about:blank', closed: false });
    loading.add(other);
    happens({ on: 'popup', tab: other, opener: tab, url: 'about:blank', attached: true });
    assert.equal(await Promise.race([over, early()]), 'waits');
    pages.set(other, { address: url, closed: false });
    assert.partialDeepStrictEqual(told()[0], { address: url, isKnown: false });
    happens({ on: 'went', tab: other, url });
    await over;
    assert.partialDeepStrictEqual(told(), [
      { is: 'new tab', address: url, isKnown: true },
      { is: 'refused by server', request: { method: undefined, url }, status: 409, says: 'No seats left' },
    ]);
  });

  void test('of the page of a new tab it is known which one opened it, once Playwright has it', () => {
    const { around, page, script, users, pages, context, opened, happens } = setUp();
    tellNewTabs(around);
    users.set(tab, script);
    pages.set(tab, { address: 'https://a.example/', closed: false });
    context.emit('page', page);
    assert.deepEqual(opened, [], 'nobody opened that one');
    // Here every page has the same number.
    happens({ on: 'popup', tab, opener: tab, url: 'https://a.example/orders', attached: true });
    context.emit('page', page);
    context.emit('page', page);
    assert.equal(opened.length, 1);
    assert.equal(opened[0]?.[0], page);
  });

  void test('a tab that was opened blank and stays so is not waited for', async () => {
    const { around, script, users, pages, happens, told } = setUp();
    tellNewTabs(around);
    users.set(tab, script);
    pages.set(other, { address: 'about:blank', closed: false });
    happens({ on: 'popup', tab: other, opener: tab, url: 'about:blank', attached: true });
    const late = new Promise((later) => setTimeout(later, 0, 'late'));
    assert.notEqual(await Promise.race([script.allFinished(), late]), 'late');
    assert.partialDeepStrictEqual(told(), [{ address: 'about:blank', isThere: true, isKnown: true }]);
  });
});
