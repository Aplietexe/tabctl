// Who asks for the front to be given back, and when. That it works is seen in browsers: test/system/browser-side/front.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FrontWatch } from '../../../src/os/system.ts';
import type { Place } from '../../../src/shared/channel.ts';
import { Front } from '../../../src/program/front.ts';
import { Relay } from '../../../src/program/relay/relay.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { browser } from './played.ts';

/** A browser of which nothing is real, and a list of all that happened, in order. */
function played() {
  const { channel, heard, say, settled, toProgram } = browser();
  const happened: string[] = [];
  const seesAlready = Promise.withResolvers<void>();
  const watchFront = (): FrontWatch => {
    happened.push('watch');
    return {
      ready: seesAlready.promise,
      ended: new Promise(() => {}),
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
        happened.push(message.op);
        const result = message.op === 'attach' ? { target: 'page' } : { tab: message.id };
        say({ reply: message.id, result });
      }
    }
  };
  return { channel, happened, watchFront, sees: seesAlready.resolve, heard, answers, say, settled, toProgram };
}

test('in Chrome the tab is made at once, but its page can open nothing before somebody watches', async () => {
  const { channel, happened, watchFront, sees, answers } = played();
  const making = new Front(channel, { watchFront }).create();
  void making.then(() => happened.push('the agent has it'));
  await answers();
  assert.deepEqual(happened, ['watch', 'create']);
  sees();
  await making;
  assert.deepEqual(happened, ['watch', 'create', 'the agent has it']);
});

test('where no browser comes to the front nothing is asked', async () => {
  const { channel, happened, answers } = played();
  const making = new Front(channel, {}).create();
  await answers();
  await making;
  assert.deepEqual(happened, ['create']);
});

test('a window of agents goes under all others, and the size says which one a page opened', async () => {
  const { channel, happened, watchFront, say, settled } = played();
  const putsUnder = (popup?: object): void => void happened.push(`under ${JSON.stringify(popup ?? 'the tabs')}`);
  const front = new Front(channel, { watchFront: () => ({ ...watchFront(), putsUnder }) });
  front.used();
  const size = { width: 400, height: 300 };
  say({ event: 1, is: { on: 'agentsWindow', isPopup: false, ...size } });
  say({ event: 2, is: { on: 'agentsWindow', isPopup: true, ...size } });
  await settled();
  assert.deepEqual(happened, [
    'watch',
    'under "the tabs"',
    `under {"on":"agentsWindow","isPopup":true,"width":400,"height":300}`,
  ]);
});

test('the extension asks whose a window in front is, and the one that watches answers', async () => {
  const { channel, happened, watchFront, sees, heard, say, settled } = played();
  const [here, there] = [0, 700].map((left) => ({ left, top: 0, width: 600, height: 500 })) as [Place, Place];
  const asked: unknown[] = [];
  let bring: (at: Place | null) => void = () => {};
  let isUnknown = (): void => {};
  const watch = (): FrontWatch => ({
    ...watchFront(),
    onBring: (listener) => void (bring = listener),
    onUnknown: (listener) => void (isUnknown = listener),
    whose: async (kind, at) => {
      asked.push([kind, at]);
      return kind === 'agents' ? { is: 'back', at: there } : { is: 'person', at: null };
    },
  });
  new Front(channel, { watchFront: watch }).used();
  await settled();
  assert.equal(heard.length, 0, 'before it sees anything nobody asks it');
  sees();
  say({ event: 1, is: { on: 'inFront', id: 1, kind: 'agents', at: here } });
  say({ event: 2, is: { on: 'inFront', id: 2, kind: 'persons', at: there } });
  await settled();
  bring(there);
  isUnknown();
  await settled();
  const given = heard.map((message) => ('op' in message ? [message.op, message.give] : []));
  assert.deepEqual(given, [
    ['watched', { is: true }],
    ['whose', { id: 1, is: 'back', at: there }],
    ['whose', { id: 2, is: 'person', at: null }],
    ['whose', { id: 0, is: 'back', at: there }],
    ['whose', { id: 0, is: 'away', at: null }],
  ]);
  assert.deepEqual(asked, [
    ['agents', here],
    ['persons', there],
  ]);
  assert.deepEqual(happened, ['watch']);
});

test('a page of an agent opens a tab by itself', async () => {
  const { channel, happened, watchFront, say, settled } = played();
  const front = new Front(channel, { watchFront });
  front.used();
  front.used();
  say({ event: 1, is: { on: 'popup', tab: 2, opener: 1, url: 'http://a.test/', attached: true } });
  await settled();
  assert.deepEqual(happened, ['watch', 'give back']);
});

test('the opener warns before the popup connects, unless the agent is only reading a personal tab', async () => {
  for (const owner of ['person', 'agents'] as const) {
    const { channel, happened, watchFront, say, settled, answers } = played();
    const relay = new Relay(channel, 'u', () => {}, new Front(channel, { watchFront }));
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
  const { channel, happened, watchFront, toProgram } = played();
  const front = new Front(channel, { watchFront });
  front.used();
  t.mock.timers.tick(119_000);
  front.used();
  t.mock.timers.tick(119_000);
  assert.deepEqual(happened, ['watch']);
  t.mock.timers.tick(2_000);
  assert.deepEqual(happened, ['watch', 'stop']);
  front.used();
  toProgram.end();
  await channel.closed;
  assert.deepEqual(happened, ['watch', 'stop', 'watch', 'stop']);
});
