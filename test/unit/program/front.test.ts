// Who asks for the front to be given back, and when. That it works is seen in browsers: test/system/browser-side/front.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FrontWatch } from '../../../src/os/system.ts';
import { Front } from '../../../src/program/front.ts';
import { Relay } from '../../../src/program/relay/relay.ts';
import type { Json } from '../../../src/shared/channel.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { browser } from './played.ts';

const HELLO = { profile: 'p', vivaldi: true, userAgent: '', extension: '', version: '1', front: true };

/** A browser of which nothing is real, and a list of all that happened, in order. */
function played(shows: boolean | 'no answer') {
  const { channel, heard, say, settled, toProgram } = browser();
  const happened: string[] = [];
  const seesAlready = Promise.withResolvers<void>();
  const watchFront = (kind: string): FrontWatch => {
    happened.push(`watch ${kind}`);
    return {
      ready: seesAlready.promise,
      away: true,
      giveBack: () => happened.push('give back'),
      stop: () => happened.push('stop'),
    };
  };
  let answered = 0;
  /** Answers what the program asked, until nothing more comes. */
  const answers = async (): Promise<void> => {
    for (let quiet = 0; quiet < 3; quiet++) {
      await settled();
      for (; answered < heard.length; answered++, quiet = 0) {
        const message = heard[answered];
        if (!message || !('op' in message)) continue;
        happened.push(
          message.op === 'wouldShow' ? `wouldShow, away: ${JSON.stringify(message.give['away'])}` : message.op,
        );
        if (message.op === 'wouldShow' && shows === 'no answer') continue;
        const result: Json =
          message.op === 'wouldShow' ? shows : message.op === 'attach' ? { target: 'page' } : { tab: message.id };
        say({ reply: message.id, result });
      }
    }
  };
  return { channel, happened, watchFront, sees: seesAlready.resolve, answers, say, settled, toProgram };
}

test('a tab that would bring the browser to the front is only made while somebody watches', async () => {
  const { channel, happened, watchFront, sees, answers } = played(true);
  const making = new Front(channel, HELLO, { watchFront }).create();
  await answers();
  assert.deepEqual(happened, ['watch vivaldi'], 'Vivaldi is not asked before the system has said who is in front');
  sees();
  await answers();
  await making;
  assert.deepEqual(happened, ['watch vivaldi', 'wouldShow, away: true', 'give back', 'create']);
});

test('in Chrome the tab is made at once, but its page can open nothing before somebody watches', async () => {
  const { channel, happened, watchFront, sees, answers } = played(true);
  const making = new Front(channel, { ...HELLO, vivaldi: false }, { watchFront }).create();
  void making.then(() => happened.push('the agent has it'));
  await answers();
  assert.deepEqual(happened, ['watch chrome', 'create']);
  sees();
  await making;
  assert.deepEqual(happened, ['watch chrome', 'create', 'the agent has it']);
});

test('the front is not taken back for a tab that shows nothing', async () => {
  const { channel, happened, watchFront, sees, answers } = played(false);
  const making = new Front(channel, HELLO, { watchFront }).create();
  sees();
  await answers();
  await making;
  assert.deepEqual(happened, ['watch vivaldi', 'wouldShow, away: true', 'create']);
});

test('a browser too busy to say whether it would show gets somebody who watches, and the tab', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { channel, happened, watchFront, sees, answers } = played('no answer');
  const making = new Front(channel, HELLO, { watchFront }).create();
  sees();
  await answers();
  t.mock.timers.tick(10_000);
  await answers();
  await making;
  assert.deepEqual(happened, ['watch vivaldi', 'wouldShow, away: true', 'give back', 'create']);
});

test('where no browser comes to the front nothing is asked', async () => {
  const { channel, happened, answers } = played(true);
  const making = new Front(channel, HELLO, {}).create();
  await answers();
  await making;
  assert.deepEqual(happened, ['create']);
});

test('a page of an agent opens a tab by itself', async () => {
  const { channel, happened, watchFront, say, settled } = played(true);
  const front = new Front(channel, { ...HELLO, vivaldi: false }, { watchFront });
  front.used();
  front.used();
  say({ event: 1, is: { on: 'popup', tab: 2, opener: 1, url: 'http://a.test/', attached: true } });
  await settled();
  assert.deepEqual(happened, ['watch chrome', 'give back']);
});

test('the opener warns before the popup connects, unless the agent is only reading a personal tab', async () => {
  for (const owner of ['person', 'agents'] as const) {
    const { channel, happened, watchFront, say, settled, answers } = played(true);
    const relay = new Relay(channel, HELLO, () => {}, new Front(channel, HELLO, { watchFront }));
    const tab = 1 as TabId;
    const connecting = relay.openTab(tab, owner);
    await answers();
    await connecting;
    say({ event: 1, is: { on: 'cdp', tab, method: 'Page.windowOpen', params: {} } });
    await settled();
    assert.equal(happened.includes('give back'), owner === 'agents');
  }
});

test('nobody watches when the agents have been gone for a while, and again when one comes back', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { channel, happened, watchFront, toProgram } = played(true);
  const front = new Front(channel, HELLO, { watchFront });
  front.used();
  t.mock.timers.tick(119_000);
  front.used();
  t.mock.timers.tick(119_000);
  assert.deepEqual(happened, ['watch vivaldi']);
  t.mock.timers.tick(2_000);
  assert.deepEqual(happened, ['watch vivaldi', 'stop']);
  front.used();
  toProgram.end();
  await channel.closed;
  assert.deepEqual(happened, ['watch vivaldi', 'stop', 'watch vivaldi', 'stop']);
});
