// What the SPEC says about tabs, one sentence at a time, with exact times and facts. Orders of events that nobody thought
// of are for tabs.test.ts.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { JobId, TabId } from '../../../src/core/names.ts';
import { read, start, write, type SeenTab } from '../../../src/core/tabs-saved.ts';
import {
  step,
  tabsOf,
  useOf,
  type AskId,
  type BrowserRun,
  type TabEvent,
  type TabOrder,
  type Tabs,
} from '../../../src/core/tabs.ts';

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const a = 'job-a' as JobId;
const b = 'job-b' as JobId;
const c = 'job-c' as JobId;
const id = (n: number) => n as TabId;
const ask = (n: number) => n as AskId;

class Core {
  state: Tabs;
  attempt = 0;
  constructor(saved = '', seen: readonly SeenTab[] = [], now = 0, browser?: BrowserRun) {
    [this.state] = start(read(saved), seen, now, browser);
  }
  /** What it orders, without the bookkeeping. */
  at(now: number, ...events: TabEvent[]): TabOrder[] {
    return events.flatMap((event) => {
      const [state, orders] = step(this.state, event, now);
      this.state = state;
      for (const order of orders) if (order.do === 'connect') this.attempt = order.attempt;
      return orders.filter((order) => order.do !== 'save' && order.do !== 'wake');
    });
  }
  /** The browser connects what we ordered last. */
  connects(now: number, tab: number, address = `https://site/${tab}`): TabOrder[] {
    return this.at(now, { on: 'connected', tab: id(tab), attempt: this.attempt, address });
  }
  begins(...jobs: JobId[]): this {
    for (const job of jobs) this.at(0, { on: 'began', job });
    return this;
  }
  /** A script has a new tab of the agents, at an address of its own. */
  opens(now: number, job: JobId, tab: number): void {
    const purpose = { is: 'new', ask: ask(1000 + tab) } as const;
    this.at(now, { on: 'wanted new', ask: purpose.ask, job }, { on: 'created', for: purpose, tab: id(tab) });
    assert.deepEqual(this.connects(now, tab, 'about:blank'), [{ do: 'grant', ask: purpose.ask, tab: id(tab) }]);
    this.at(now, { on: 'went', tab: id(tab), address: `https://site/${tab}` });
  }
  wants(now: number, job: JobId, tab: number, n: number): TabOrder[] {
    return this.at(now, { on: 'wanted', ask: ask(n), job, tab: id(tab) });
  }
  over = (now: number, job: JobId): TabOrder[] => this.at(now, { on: 'over', job });
  time = (now: number): TabOrder[] => this.at(now, { on: 'time' });
}

void describe('who may use a tab', () => {
  void test('another script waits 10 s, and is then told which job has it and since when', () => {
    const core = new Core().begins(a, b);
    core.opens(3 * SECOND, a, 1);
    assert.deepEqual(core.wants(5 * SECOND, b, 1, 7), []);
    assert.deepEqual(core.time(15 * SECOND - 1), []);
    const why = { is: 'in use', tab: id(1), by: a, since: 3 * SECOND };
    assert.deepEqual(core.time(15 * SECOND), [{ do: 'refuse', ask: 7, why }]);
  });

  void test('whoever asked first gets it, as soon as it is free', () => {
    const core = new Core().begins(a, b, c);
    core.opens(0, a, 1);
    core.wants(1, b, 1, 7);
    core.wants(2, c, 1, 8);
    assert.deepEqual(core.over(3, a), [{ do: 'grant', ask: 7, tab: 1 }]);
    assert.deepEqual(core.over(4, b), [{ do: 'grant', ask: 8, tab: 1 }]);
  });

  void test('a script that has a tab gets it again at once', () => {
    const core = new Core().begins(a);
    core.opens(0, a, 1);
    assert.deepEqual(core.wants(1, a, 1, 7), [{ do: 'grant', ask: 7, tab: 1 }]);
  });

  void test('a tab that never existed is said to be none', () => {
    const core = new Core().begins(a);
    assert.deepEqual(core.wants(0, a, 5, 7), [{ do: 'connect', tab: 5, agents: false, attempt: 1 }]);
    const event = { on: 'not connected', tab: id(5), attempt: 1, exists: false, why: 'No tab' } as const;
    assert.deepEqual(core.at(1, event), [{ do: 'refuse', ask: 7, why: { is: 'no such tab', tab: 5 } }]);
  });

  void test('a connection that was given up on does not count when it is made after all', () => {
    const core = new Core().begins(a);
    core.wants(0, a, 1, 7);
    const late = core.attempt;
    core.time(15 * SECOND);
    core.time(25 * SECOND);
    core.wants(26 * SECOND, a, 1, 8);
    const old = { on: 'connected', tab: id(1), attempt: late, address: 'https://site/1' } as const;
    assert.deepEqual(core.at(27 * SECOND, old), []);
    assert.deepEqual(core.connects(28 * SECOND, 1), [{ do: 'grant', ask: 8, tab: 1 }]);
  });

  void test('a new tab that cannot be made is refused with the reason', () => {
    const core = new Core().begins(a);
    core.at(0, { on: 'wanted new', ask: ask(7), job: a });
    const orders = core.at(1, { on: 'not created', for: { is: 'new', ask: ask(7) }, why: 'no window' });
    assert.deepEqual(orders, [{ do: 'refuse', ask: 7, why: { is: 'no new tab', why: 'no window' } }]);
  });

  void test('its answer ends with the tabs it left open, and nobody else has them', () => {
    const core = new Core().begins(a, b);
    core.opens(0, a, 1);
    core.opens(0, a, 2);
    core.opens(0, b, 3);
    core.at(1, { on: 'script closes', tab: id(2) });
    assert.deepEqual(tabsOf(core.state, a), [1]);
    assert.deepEqual(useOf(core.state, id(3)), { of: 'agents', by: b });
    core.over(2, b);
    assert.deepEqual(useOf(core.state, id(3)), { of: 'agents' });
  });
});

void describe('questions of a page', () => {
  const question = (tab: number, kind: 'alert' | 'confirm' | 'beforeunload' | 'prompt', heard = false) =>
    ({ on: 'asked', tab: id(tab), kind, says: 'Remove?', heard }) as const;

  void test('without a listener tabctl says no and tells the script how it ended', () => {
    const core = new Core().begins(a);
    core.opens(0, a, 1);
    assert.deepEqual(core.at(1, question(1, 'confirm')), [{ do: 'answer', tab: 1, yes: false }]);
    const fact = { is: 'asked', tab: id(1), kind: 'confirm', says: 'Remove?', answer: 'no', by: 'tabctl' };
    assert.deepEqual(core.at(2, { on: 'question closed', tab: id(1), yes: false }), [{ do: 'tell', job: a, fact }]);
  });

  void test('a listener of the script answers', () => {
    const core = new Core().begins(a);
    core.opens(0, a, 1);
    assert.deepEqual(core.at(1, { ...question(1, 'prompt', true), says: 'Name?' }), []);
    const answer = { on: 'script answers', tab: id(1), yes: true, text: 'Ada' } as const;
    assert.deepEqual(core.at(2, answer), [{ do: 'answer', tab: 1, yes: true, text: 'Ada' }]);
    assert.deepEqual(core.at(3, answer), []);
    const fact = { is: 'asked', tab: 1, kind: 'prompt', says: 'Name?', answer: 'yes', by: 'script', typed: 'Ada' };
    assert.deepEqual(core.at(4, { on: 'question closed', tab: id(1), yes: true }), [{ do: 'tell', job: a, fact }]);
  });

  void test("a page of the person that asks before it is left stays, and the script's close with it", () => {
    const core = new Core().begins(a);
    core.wants(0, a, 9, 7);
    core.connects(0, 9);
    core.at(1, { on: 'script closes', tab: id(9) });
    assert.deepEqual(core.at(2, question(9, 'beforeunload')), [{ do: 'answer', tab: 9, yes: false }]);
    assert.deepEqual(tabsOf(core.state, a), [9]);
  });

  void test('after a listener cancels a close the next script can use the tab at once', () => {
    const core = new Core().begins(a, b);
    core.wants(0, a, 9, 7);
    core.connects(0, 9);
    core.at(1, { on: 'script closes', tab: id(9) }, question(9, 'beforeunload', true));
    core.at(2, { on: 'script answers', tab: id(9), yes: false }, { on: 'question closed', tab: id(9), yes: false });
    core.over(3, a);
    assert.deepEqual(core.wants(4, b, 9, 8), [{ do: 'grant', ask: 8, tab: 9 }]);
  });

  void test("a page of the agents may be left, and in a tab nobody uses the person's questions are theirs", () => {
    const core = new Core().begins(a);
    core.opens(0, a, 1);
    assert.deepEqual(core.at(1, question(1, 'beforeunload')), [{ do: 'answer', tab: 1, yes: true }]);
    core.wants(2, a, 9, 7);
    core.connects(2, 9);
    core.over(3, a);
    assert.deepEqual(core.at(4, question(9, 'alert')), []);
  });
});

void describe('unused tabs', () => {
  void test('agents’ tabs close after 2 h, or when the agent said, or never', () => {
    const core = new Core().begins(a);
    for (const tab of [1, 2, 3]) core.opens(0, a, tab);
    core.at(0, { on: 'kept', tab: id(2), idle: 5 * HOUR }, { on: 'kept', tab: id(3), idle: 'never' });
    core.over(HOUR, a);
    const closed = (now: number) => core.time(now).filter((order) => order.do === 'close');
    assert.deepEqual(closed(3 * HOUR - 1), []);
    assert.deepEqual(closed(3 * HOUR), [{ do: 'close', tab: 1 }]);
    core.at(3 * HOUR, { on: 'removed', tab: id(1) });
    assert.deepEqual(closed(6 * HOUR), [{ do: 'close', tab: 2 }]);
    core.at(6 * HOUR, { on: 'removed', tab: id(2) });
    assert.deepEqual(closed(1000 * HOUR), []);
  });

  void test('the person’s tabs never close by themselves', () => {
    const core = new Core().begins(a);
    core.wants(0, a, 9, 7);
    core.connects(0, 9);
    core.over(1, a);
    assert.deepEqual(core.time(100 * HOUR), [{ do: 'let go', tab: 9 }]);
  });

  void test('the connection goes after 60 s, unless a script runs or something listens to the tab', () => {
    const core = new Core().begins(a, b);
    core.opens(0, a, 1);
    core.opens(0, a, 2);
    core.at(0, { on: 'listened', tab: id(2), listened: true });
    core.over(0, a);
    assert.deepEqual(core.time(90 * SECOND), []);
    assert.deepEqual(core.over(100 * SECOND, b), [{ do: 'let go', tab: 1 }]);
  });
});

void describe('coming back to a tab', () => {
  /** Tab 1 went unused, and was closed after 2 h. */
  const timedOut = () => {
    const core = new Core().begins(a, b);
    core.opens(0, a, 1);
    core.over(0, a);
    core.at(2 * HOUR, { on: 'time' }, { on: 'removed', tab: id(1) });
    return core.begins(a);
  };
  const lost = { tab: id(1), because: 'idle', idle: 2 * HOUR, address: 'https://site/1' };
  const purpose = { is: 'lost', tab: id(1) } as const;

  void test('a late reply cannot give a lost name to a blank tab already closing', () => {
    const core = timedOut();
    const now = 3 * HOUR;
    core.wants(now, a, 1, 7);
    core.at(now, { on: 'appeared', tab: id(2), agents: true, address: 'about:blank' });
    assert.deepEqual(core.time(now + 10 * SECOND), [{ do: 'close', tab: 2 }]);
    const late = now + 11 * SECOND;
    const why = { ...lost, is: 'not reopened', why: 'it was closed while it was being opened' };
    assert.deepEqual(core.at(late, { on: 'created', for: purpose, tab: id(2) }), [{ do: 'refuse', ask: 7, why }]);
    assert.deepEqual(core.wants(late, b, 1, 8), [{ do: 'create', for: purpose }]);
  });

  void test('its page is opened once for everybody who asks, and their scripts do not run', () => {
    const core = timedOut();
    assert.deepEqual(core.wants(3 * HOUR, a, 1, 7), [{ do: 'create', for: purpose }]);
    assert.deepEqual(core.wants(3 * HOUR, b, 1, 8), []);
    core.at(3 * HOUR, { on: 'created', for: purpose, tab: id(2) });
    assert.deepEqual(core.connects(3 * HOUR, 2, 'about:blank'), [{ do: 'go', tab: 2, address: 'https://site/1' }]);
    const why = { ...lost, is: 'reopened', now: 2 };
    const refused = [7, 8].map((n) => ({ do: 'refuse', ask: n, why }));
    assert.deepEqual(core.at(3 * HOUR, { on: 'arrived', tab: id(2) }), refused);
    assert.deepEqual(core.wants(3 * HOUR, b, 1, 9), [{ do: 'refuse', ask: 9, why }]);
  });

  const reopened = () => {
    const core = timedOut();
    core.wants(3 * HOUR, a, 1, 7);
    core.at(3 * HOUR, { on: 'created', for: purpose, tab: id(2) });
    core.connects(3 * HOUR, 2, 'about:blank');
    core.at(3 * HOUR, { on: 'arrived', tab: id(2) });
    return core;
  };

  const closingAgain = () => {
    const core = reopened();
    core.over(3 * HOUR, a);
    assert.deepEqual(core.time(5 * HOUR), [{ do: 'close', tab: 2 }]);
    return core;
  };

  void test('the old name waits for the close even if the new tab cannot reconnect', () => {
    const core = reopened();
    const now = 3 * HOUR;
    core.wants(now, a, 2, 8);
    core.at(now, { on: 'cut', tab: id(2) }, { on: 'script closes', tab: id(2) });
    assert.deepEqual(core.wants(now, a, 1, 9), []);
    const failed = { on: 'not connected', tab: id(2), attempt: core.attempt, exists: true, why: 'gone' } as const;
    assert.deepEqual(core.at(now, failed), []);
    const why = { is: 'closed', tab: 1, by: 'script', address: lost.address };
    assert.deepEqual(core.at(now, { on: 'removed', tab: id(2) }), [{ do: 'refuse', ask: 9, why }]);
  });

  void test('a script asking by the old name does not compete for the new tab when the close times out', () => {
    const core = reopened();
    const now = 3 * HOUR;
    core.wants(now, a, 2, 8);
    core.at(now, { on: 'script closes', tab: id(2) });
    assert.deepEqual(core.wants(now, b, 1, 9), []);
    const why = { ...lost, is: 'reopened', now: 2 };
    assert.deepEqual(core.time(now + 10 * SECOND), [{ do: 'refuse', ask: 9, why }]);
  });

  void test('the old name leads to the newest tab even while the second one is closing', () => {
    const core = closingAgain();
    assert.deepEqual(core.wants(5 * HOUR, b, 1, 8), []);
    const again = { is: 'lost', tab: id(2) } as const;
    assert.deepEqual(core.at(5 * HOUR, { on: 'removed', tab: id(2) }), [{ do: 'create', for: again }]);
    assert.deepEqual(core.wants(6 * HOUR, b, 1, 9), []);
    core.at(6 * HOUR, { on: 'created', for: again, tab: id(3) });
    core.connects(6 * HOUR, 3, 'about:blank');
    const why = { ...lost, is: 'reopened', now: 3 };
    const replies = [8, 9].map((ask) => ({ do: 'refuse', ask, why }));
    assert.deepEqual(core.at(6 * HOUR, { on: 'arrived', tab: id(3) }), replies);
  });

  void test('if the second tab stays, a script using the first name still cannot run in it', () => {
    const core = closingAgain();
    assert.deepEqual(core.wants(5 * HOUR, b, 1, 8), []);
    const why = { ...lost, is: 'reopened', now: 2 };
    assert.deepEqual(core.at(5 * HOUR, { on: 'not closed', tab: id(2) }), [{ do: 'refuse', ask: 8, why }]);
  });

  void test('if the script ends while the second tab closes, there is no third tab', () => {
    const core = closingAgain();
    core.wants(5 * HOUR, b, 1, 8);
    assert.deepEqual(core.over(5 * HOUR, b), [{ do: 'refuse', ask: 8, why: { is: 'over' } }]);
    assert.deepEqual(core.at(5 * HOUR, { on: 'removed', tab: id(2) }), []);
  });

  void test('if that fails they are told why, and the next one tries again', () => {
    const core = timedOut();
    core.wants(3 * HOUR, a, 1, 7);
    const why = { ...lost, is: 'not reopened', why: 'no window' };
    const orders = core.at(3 * HOUR, { on: 'not created', for: purpose, why: 'no window' });
    assert.deepEqual(orders, [{ do: 'refuse', ask: 7, why }]);
    assert.deepEqual(core.wants(3 * HOUR, b, 1, 8), [{ do: 'create', for: purpose }]);
  });

  for (const by of ['script', 'person'] as const)
    void test(`one closed by the ${by} only gives its address`, () => {
      const core = new Core().begins(a);
      core.opens(0, a, 1);
      if (by === 'script') core.at(1, { on: 'script closes', tab: id(1) });
      core.at(2, { on: 'removed', tab: id(1) });
      const why = { is: 'closed', tab: id(1), by, address: 'https://site/1' };
      assert.deepEqual(core.wants(3, a, 1, 7), [{ do: 'refuse', ask: 7, why }]);
    });
});

void describe('windows that pages open', () => {
  void test('belong to the script of the page, and are the agents’ only if that page is', () => {
    const core = new Core().begins(a);
    core.opens(0, a, 1);
    core.wants(0, a, 9, 7);
    core.connects(0, 9);
    const popup = (tab: number, opener: number) =>
      core.at(1, { on: 'popup', tab: id(tab), opener: id(opener), address: 'https://pop/' });
    assert.deepEqual(popup(2, 1), [{ do: 'connect', tab: 2, agents: true, attempt: 3 }]);
    assert.deepEqual(popup(10, 9), [{ do: 'connect', tab: 10, agents: false, attempt: 4 }]);
    assert.deepEqual(tabsOf(core.state, a), [1, 9, 2, 10]);
  });

  void test('of a secret page are secret too, and only their site is known', () => {
    const core = new Core().begins(a);
    core.opens(0, a, 1);
    core.at(1, { on: 'marked secret', tab: id(1) });
    const popup = (tab: number) =>
      core.at(2, { on: 'popup', tab: id(tab), opener: id(1), address: 'https://pop/new?key=KEY#KEY' });
    popup(2);
    core.at(3, { on: 'script closes', tab: id(1) }, { on: 'removed', tab: id(1) });
    popup(3);
    for (const tab of [2, 3]) {
      const { secret, address } = core.state.open.get(id(tab)) ?? {};
      assert.deepEqual({ secret, address }, { secret: true, address: 'https://pop/' });
    }
    assert.doesNotMatch(write(core.state), /KEY/);
  });

  void test('a secret popup can be announced after a script asked for its number and the opener was released', () => {
    const core = new Core().begins(a, b);
    core.wants(0, a, 1, 1);
    core.connects(0, 1);
    core.at(0, { on: 'marked secret', tab: id(1) });
    core.wants(0, b, 2, 2);
    core.over(0, a);
    core.at(0, { on: 'popup', tab: id(2), opener: id(1), address: 'https://site/private' });
    const why = { is: 'closed', tab: 2, by: 'person', address: 'https://site/' };
    assert.deepEqual(core.at(0, { on: 'removed', tab: id(2) }), [{ do: 'refuse', ask: 2, why }]);
  });

  void test('learning which page opened a window just before quit does not make its old close a restart', () => {
    const core = new Core().begins(a);
    core.opens(0, a, 1);
    const tab = id(2);
    const address = 'https://site/2';
    core.at(0, { on: 'suppressed', tab, kind: 'alert', says: 'private' }, { on: 'removed', tab });
    core.time(61 * SECOND);
    assert.doesNotMatch(JSON.stringify([...core.state.early]), /private/);
    assert.deepEqual(core.at(62 * SECOND, { on: 'popup', tab, opener: id(1), address }), []);
    core.at(63 * SECOND, { on: 'browser ended' });
    const next = new Core(write(core.state), [], 64 * SECOND).begins(b);
    const why = { is: 'closed', tab, address, by: 'person' };
    assert.deepEqual(next.wants(65 * SECOND, b, 2, 8), [{ do: 'refuse', ask: 8, why }]);
  });

  void test('a private popup identified after it closed stays private when the browser quits', () => {
    const core = new Core().begins(a, b);
    core.opens(0, a, 1);
    core.at(0, { on: 'marked secret', tab: id(1) });
    const address = 'https://site/private';
    const pageKey = 'a'.repeat(20);
    core.wants(0, b, 2, 1);
    core.at(0, { on: 'connected', tab: id(2), attempt: core.attempt, address, pageKey });
    core.over(0, b);
    const orders = core.at(
      1,
      { on: 'suppressed', tab: id(2), kind: 'alert', says: 'private' },
      { on: 'removed', tab: id(2) },
      { on: 'popup', tab: id(2), opener: id(1), address },
      { on: 'browser ended' },
    );
    assert.deepEqual(orders, []);
    assert.doesNotMatch(write(core.state), /private/);
    assert.equal(core.state.open.get(id(2))?.secret, true);
    const other = { tab: id(3), agents: true, address: 'https://site/other', pageKey: 'b'.repeat(20) };
    const back = { tab: id(4), agents: true, address, pageKey };
    const next = new Core(write(core.state), [other, back], SECOND).begins(a);
    const why = { is: 'reopened', tab: 2, now: 4, because: 'restart', idle: 2 * HOUR, address: 'https://site/' };
    assert.deepEqual(next.wants(SECOND, a, 2, 8), [{ do: 'refuse', ask: 8, why }]);
  });

  void test('of a secret tab that is gone only the site is told, also by the next program', () => {
    const core = new Core().begins(a);
    for (const tab of [1, 2]) {
      core.opens(0, a, tab);
      const address = `https://bank/${tab}?key=KEY`;
      core.at(1, { on: 'went', tab: id(tab), address }, { on: 'marked secret', tab: id(tab) });
    }
    core.at(2, { on: 'removed', tab: id(1) });
    const closed = { is: 'closed', tab: 1, by: 'person', address: 'https://bank/' };
    assert.deepEqual(core.wants(3, a, 1, 7), [{ do: 'refuse', ask: 7, why: closed }]);
    // The browser was started again, and nobody brought the other one back.
    const next = new Core(write(core.state), [], 4).begins(a);
    assert.deepEqual(next.wants(5, a, 1, 7), [{ do: 'refuse', ask: 7, why: closed }]);
    next.wants(5, a, 2, 8);
    next.at(6, { on: 'created', for: { is: 'lost', tab: id(2) }, tab: id(3) });
    assert.deepEqual(next.connects(7, 3, 'about:blank'), [{ do: 'go', tab: 3, address: 'https://bank/2?key=KEY' }]);
    const [refused] = next.at(8, { on: 'arrived', tab: id(3) });
    assert.ok(refused?.do === 'refuse' && refused.why.is === 'reopened');
    assert.equal(refused.why.address, 'https://bank/');
    assert.equal(next.state.open.get(id(3))?.secret, true);
  });

  void test('one that stands still is opened again, and the script is told', () => {
    const core = new Core().begins(a);
    core.opens(0, a, 1);
    core.at(0, { on: 'popup', tab: id(2), opener: id(1), address: 'https://pop/' });
    const purpose = { is: 'window', job: a, address: 'https://pop/' } as const;
    assert.deepEqual(core.time(5 * SECOND), [
      { do: 'close', tab: 2 },
      { do: 'create', for: purpose },
    ]);
    core.at(5 * SECOND, { on: 'created', for: purpose, tab: id(3) });
    core.connects(5 * SECOND, 3, 'about:blank');
    const became = { is: 'opened again', now: 3 };
    const fact = { is: 'stood still', address: 'https://pop/', became };
    assert.deepEqual(core.at(6 * SECOND, { on: 'arrived', tab: id(3) }), [{ do: 'tell', job: a, fact }]);
    assert.deepEqual(tabsOf(core.state, a), [1, 3]);
  });
});

void describe('after the program ended', () => {
  const agents = (tab: number, address = `https://site/${tab}`): SeenTab => ({ tab: id(tab), address, agents: true });
  const before = () => {
    const core = new Core().begins(a);
    core.opens(0, a, 1);
    core.opens(0, a, 2);
    core.at(0, { on: 'marked secret', tab: id(2) }, { on: 'over', job: a });
    return core;
  };

  void test('in the same browser tabs keep their numbers, and one that is missing was closed by the person', () => {
    const core = new Core(write(before().state), [agents(2)], SECOND).begins(a);
    assert.equal(core.state.open.get(id(2))?.secret, true);
    const why = { is: 'closed', tab: id(1), by: 'person', address: 'https://site/1' };
    assert.deepEqual(core.wants(SECOND, a, 1, 7), [{ do: 'refuse', ask: 7, why }]);
  });

  void test('a restarted browser brings tabs back for 2 minutes, and they are not opened twice', () => {
    const core = new Core(write(before().state), [], SECOND).begins(a);
    core.at(100 * SECOND, { on: 'appeared', ...agents(51, 'https://site/1') });
    const lost = { tab: id(1), because: 'restart', idle: 2 * HOUR, address: 'https://site/1' };
    const orders = core.wants(100 * SECOND, a, 1, 7);
    assert.deepEqual(orders, [{ do: 'refuse', ask: 7, why: { ...lost, is: 'reopened', now: 51 } }]);
    core.at(121 * SECOND, { on: 'appeared', ...agents(52, 'https://site/2') });
    const purpose = { is: 'lost', tab: id(2) };
    assert.deepEqual(core.wants(122 * SECOND, a, 2, 8), [{ do: 'create', for: purpose }]);
  });

  void test('the browser restarts again before it announces the copy of a tab we reopened', () => {
    const core = new Core(write(before().state), [], SECOND).begins(a);
    const address = 'https://site/1';
    const again = 62 * SECOND;
    core.wants(again, a, 1, 7);
    core.at(again, { on: 'created', for: { is: 'lost', tab: id(1) }, tab: id(3) });
    core.connects(again, 3, 'about:blank');
    core.at(again, { on: 'arrived', tab: id(3) }, { on: 'went', tab: id(3), address });
    const next = new Core(write(core.state), [agents(4, address)], again).begins(a);
    next.at(
      123 * SECOND,
      { on: 'appeared', ...agents(5, address), agents: false },
      { on: 'appeared', ...agents(6, address) },
      { on: 'appeared', ...agents(7, address) },
    );
    assert.deepEqual(next.time(133 * SECOND), [{ do: 'close', tab: 6 }]);
    assert.deepEqual([...next.state.open.keys()], [4, 6]);
    const why = { is: 'reopened', tab: 1, now: 4, because: 'restart', idle: 2 * HOUR, address };
    assert.deepEqual(next.wants(134 * SECOND, a, 1, 8), [{ do: 'refuse', ask: 8, why }]);
  });

  void test('a browser that quits closes its tabs first, and that was not the person', () => {
    const core = before();
    core.at(SECOND, { on: 'removed', tab: id(1) });
    core.at(40 * SECOND, { on: 'removed', tab: id(2) });
    core.at(41 * SECOND, { on: 'browser ended' });
    const next = new Core(write(core.state), [], HOUR).begins(a);
    next.at(HOUR + SECOND, { on: 'appeared', ...agents(52, 'https://site/2') });
    const why = { is: 'closed', tab: id(1), by: 'person', address: 'https://site/1' };
    assert.deepEqual(next.wants(HOUR + 2 * SECOND, a, 1, 7), [{ do: 'refuse', ask: 7, why }]);
    const lost = { tab: id(2), because: 'restart', idle: 2 * HOUR, address: 'https://site/' };
    const orders = next.wants(HOUR + 2 * SECOND, a, 2, 8);
    assert.deepEqual(orders, [{ do: 'refuse', ask: 8, why: { ...lost, is: 'reopened', now: 52 } }]);
    assert.equal(next.state.open.get(id(52))?.secret, true);
  });

  const privatePage = 'https://site/private';
  const restartWithPopup = (idle?: number) => {
    const core = before();
    core.at(1, { on: 'popup', tab: id(3), opener: id(2), address: privatePage });
    if (idle !== undefined) core.at(1, { on: 'kept', tab: id(3), idle });
    return new Core(write(core.state), [], SECOND).begins(a);
  };

  void test('the browser restores a secret popup of which only the site was saved', () => {
    const next = restartWithPopup(HOUR);
    next.at(
      SECOND,
      { on: 'appeared', ...agents(50, privatePage), agents: false },
      { on: 'appeared', ...agents(51, 'https://site/1') },
      { on: 'appeared', ...agents(53, privatePage) },
      { on: 'appeared', ...agents(54, 'https://site/other-private') },
      { on: 'appeared', ...agents(55, 'https://site/') },
    );
    assert.equal(next.state.open.has(id(50)), false);
    assert.equal(next.state.open.get(id(51))?.secret, false);
    assert.equal(next.state.open.get(id(53))?.secret, true);
    assert.equal(next.state.open.get(id(54))?.secret, true);
    assert.equal(next.state.open.get(id(55))?.secret, true);
    const saved = write(next.state);
    assert.doesNotMatch(saved, /private/);
    const updated = new Core(saved, [agents(53, privatePage)], 2 * SECOND);
    assert.doesNotMatch(write(updated.state), /private/);
    const why = { is: 'reopened', tab: 3, now: 53, because: 'restart', idle: HOUR, address: 'https://site/' };
    assert.deepEqual(next.wants(SECOND, a, 3, 7), [{ do: 'refuse', ask: 7, why }]);
    assert.deepEqual(next.time(HOUR), []);
    assert.deepEqual(next.time(HOUR + SECOND), [{ do: 'close', tab: 53 }]);
  });

  void test('a script found the restored popup before the browser announced it', () => {
    const next = restartWithPopup();
    next.wants(SECOND, a, 53, 7);
    next.connects(SECOND, 53, privatePage);
    next.at(SECOND, { on: 'appeared', ...agents(53, privatePage) });
    assert.equal(next.state.open.get(id(53))?.secret, true);
    assert.doesNotMatch(write(next.state), /private/);
  });

  void test('a different page on the same private site cannot take the old name or its short lifetime', () => {
    const core = before();
    const saved = { address: privatePage, pageKey: 'a'.repeat(20) };
    core.at(1, { on: 'popup', tab: id(3), opener: id(2), ...saved }, { on: 'kept', tab: id(3), idle: HOUR });
    const next = new Core(write(core.state), [], SECOND).begins(a);
    const other = { ...agents(53, 'https://site/other-private'), pageKey: 'b'.repeat(20) };
    next.at(SECOND, { on: 'appeared', ...other }, { on: 'appeared', ...agents(54, privatePage), ...saved });
    const why = { is: 'reopened', tab: 3, now: 54, because: 'restart', idle: HOUR, address: 'https://site/' };
    assert.deepEqual(next.wants(SECOND, a, 3, 7), [{ do: 'refuse', ask: 7, why }]);
    assert.deepEqual(next.time(HOUR + SECOND), [{ do: 'close', tab: 54 }]);
    assert.doesNotMatch(write(next.state), /private/);
  });

  void test('a private page changed its query after the script marked it', () => {
    const core = before();
    const pageKey = 'k'.repeat(20);
    core.at(1, { on: 'went', tab: id(2), address: 'https://site/2', pageKey });
    const restored = { ...agents(52, 'https://site/2?private'), pageKey };
    const next = new Core(write(core.state), [restored], SECOND).begins(a);
    const why = { is: 'reopened', tab: 2, now: 52, because: 'restart', idle: 2 * HOUR, address: 'https://site/' };
    assert.deepEqual(next.wants(SECOND, a, 2, 8), [{ do: 'refuse', ask: 8, why }]);
    assert.doesNotMatch(write(next.state), /private/);
  });

  void test('reopening the site does not make the restored private page a spare copy', () => {
    const next = restartWithPopup();
    assert.deepEqual(next.wants(SECOND, a, 3, 7), [{ do: 'create', for: { is: 'lost', tab: 3 } }]);
    next.at(SECOND, { on: 'appeared', ...agents(53, privatePage) });
    assert.deepEqual(next.time(11 * SECOND), []);
    assert.deepEqual(next.time(SECOND + 2 * HOUR), [{ do: 'close', tab: 53 }]);
  });

  void test('a tab of the person that no script has used yet is marked secret: it stays so', () => {
    const persons = { ...agents(1, 'https://person'), agents: false };
    const core = new Core('', [persons], 0, browser(1));
    core.at(0, { on: 'marked secret', tab: id(1) });
    const next = new Core(write(core.state), [persons], SECOND, browser(1)).begins(a);
    assert.equal(next.state.open.get(id(1))?.secret, true);
    // It is not theirs, so it is not closed when nobody uses it.
    assert.equal(next.state.open.get(id(1))?.of, 'person');
    // Closed before any script of this program has used it: what it opened is heard of later.
    next.at(2, { on: 'removed', tab: id(1) });
    assert.equal(next.state.gone.get(id(1))?.secret, true);
  });

  void test('a tab of the person at the same address is not taken', () => {
    const core = new Core(write(before().state), [], SECOND).begins(a);
    core.at(2 * SECOND, { on: 'appeared', ...agents(51, 'https://site/1'), agents: false });
    assert.deepEqual(core.wants(3 * SECOND, a, 1, 7), [{ do: 'create', for: { is: 'lost', tab: id(1) } }]);
  });

  const browser = (pid: number, began = 0) => ({ pid, began });
  void test('a browser that counts from the start again: the first script with an old name is told, and none runs', () => {
    const first = new Core('', [], 0, browser(1)).begins(a);
    first.opens(0, a, 1);
    first.at(0, { on: 'marked secret', tab: id(1) }, { on: 'over', job: a });
    const core = new Core(write(first.state), [agents(1)], SECOND, browser(2)).begins(a, b);
    const why = { is: 'number again', tab: id(1), address: 'https://site/' };
    assert.deepEqual(core.wants(SECOND, a, 1, 7), [{ do: 'refuse', ask: 7, why }]);
    // The browser brought it back, so it is as it was.
    assert.deepEqual(core.wants(SECOND, a, 1, 8), [{ do: 'connect', tab: 1, agents: true, attempt: 1 }]);
    assert.equal(core.state.open.get(id(1))?.secret, true);
  });

  void test('that is told also after an update in between, and when another tab has the number', () => {
    const persons = { ...agents(1, 'https://person'), agents: false };
    const core = new Core(write({ ...before().state, browser: browser(1) }), [persons], SECOND, browser(2));
    const next = new Core(write(core.state), [persons], HOUR, browser(2, SECOND)).begins(a);
    const why = { is: 'number again', tab: id(1), address: 'https://site/1' };
    assert.deepEqual(next.wants(HOUR, a, 1, 7), [{ do: 'refuse', ask: 7, why }]);
  });

  void test('a new tab of a script never gets a number that meant another one', () => {
    const core = new Core(write({ ...before().state, browser: browser(1) }), [], SECOND, browser(2)).begins(a);
    const purpose = { is: 'new', ask: ask(7) } as const;
    core.at(SECOND, { on: 'wanted new', ask: ask(7), job: a });
    assert.deepEqual(core.at(SECOND, { on: 'created', for: purpose, tab: id(1) }), [{ do: 'create', for: purpose }]);
    assert.deepEqual(core.time(12 * SECOND), [{ do: 'close', tab: id(1) }]);
  });

  void test('a process with the same number that began at another time is another browser', () => {
    const file = write({ ...before().state, browser: browser(1, HOUR) });
    assert.equal(new Core(file, [agents(1)], 2 * HOUR, browser(1, HOUR + 2 * SECOND)).state.again.size, 0);
    assert.equal(new Core(file, [agents(1)], 2 * HOUR, browser(1, HOUR + 9 * SECOND)).state.again.size, 1);
  });

  void test('a file cut short anywhere loses only the entry it was cut in', () => {
    const file = write(before().state);
    const whole = read(file);
    assert.equal(whole.length, 2);
    for (let length = 0; length <= file.length; length++) {
      const kept = read(file.slice(0, length));
      const complete = file.slice(0, length).split('\n').length - 2;
      assert.ok(kept.length >= Math.min(complete, whole.length), `cut at ${length}`);
      assert.deepEqual(kept, whole.slice(0, kept.length));
    }
  });

  void test('whatever else is in the file is left out', () => {
    const good = '{"tab":1,"address":"https://site/1","idle":"never","secret":false}';
    const bad = [
      'null',
      '[]',
      '3',
      '{"tab":"1","address":"x","idle":1}',
      '{"tab":-1,"address":"x","idle":1}',
      '{"tab":1,"address":"x","idle":"soon"}',
      '{"tab":1,"address":"x","idle":1e999}',
      '{"gone":1,"address":"x"}',
      '{"gone":1,"address":"x","at":1,"because":"rain","idle":1}',
      '\u0000\u0000',
    ];
    for (const file of [undefined, 7, '', ...bad]) assert.deepEqual(read(file), []);
    assert.equal(read([...bad, good, ...bad].join(',\n')).length, 1);
  });
});
