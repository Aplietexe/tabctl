// What password fields hold is known before a script gets anything out of its page. And nobody waits for ever.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Frame } from 'playwright-core';
import type { Browser, TabEvent } from '../../../src/program/browser.ts';
import { learnIn } from '../../../src/program/passwords.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { Secrets } from '../../../src/shared/secrets.ts';

const tab = 812 as TabId;
const question = { id: 1, kind: 'confirm', message: 'Sure?', suggested: '' } as const;

/** A page with frames. What stands in the fields of each, as soon as it answers. */
function pageOf(...frames: Promise<readonly string[]>[]) {
  let hears: (event: TabEvent) => void = () => {};
  let isAsking = false;
  const browser = {
    tabOf: () => tab,
    asks: () => isAsking,
    openClosed: async () => {},
    onEvent: (listener: typeof hears) => {
      hears = listener;
      return () => (hears = () => {});
    },
  } as unknown as Browser;
  const secrets = new Secrets();
  const made = frames.map((held) => {
    const world = { evaluate: () => held };
    const _connection = { sendMessageToServer: () => {}, toImpl: () => ({ utilityContext: async () => world }) };
    const isGone = {
      isDetached: () => held === gone,
      url: () => 'https://a.example/',
      page: () => ({ isClosed: () => false }),
    };
    return { _connection, ...isGone } as unknown as Frame;
  });
  return {
    learn: () => learnIn({ browser, secrets }, made),
    asks: () => {
      isAsking = true;
      hears({ on: 'question', tab, question });
    },
    knows: (text: string) => secrets.clean(text, [tab]) !== text,
  };
}
const silent = new Promise<never>(() => {});
const gone = Promise.reject<never>(new Error('Frame was detached'));
gone.catch(() => {});
const turns = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((next) => setImmediate(next));
};

test('what a page holds is known, and one that has gone away holds nothing', async () => {
  const page = pageOf(Promise.resolve(['correct horse']));
  await page.learn();
  assert.ok(page.knows('it is correct horse'));
  await pageOf(gone).learn();
});

test('a page that does not answer is waited for, and then the script hears it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const late = Promise.withResolvers<readonly string[]>();
  const slow = pageOf(late.promise);
  const learned = slow.learn();
  await turns();
  t.mock.timers.tick(9_000);
  late.resolve(['correct horse']);
  await learned;
  assert.ok(slow.knows('correct horse'), 'it was only busy');

  const failed = assert.rejects(pageOf(silent).learn(), /did not answer for 10 s/);
  await turns();
  t.mock.timers.tick(10_000);
  await failed;
});

test('a page that is there and cannot be read is not taken for one without a password', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const failed = assert.rejects(pageOf(gone.catch(() => assert.fail('no world'))).learn(), /did not answer for 10 s/);
  for (let ms = 0; ms <= 10_000; ms += 500) {
    await turns();
    t.mock.timers.tick(500);
  }
  await failed;
});

test('a frame that hangs, such as an advertisement, holds up its script once, and one that is slow is read', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = Promise.withResolvers<readonly string[]>();
  const page = pageOf(silent, slow.promise);
  for (const [ms, text] of [
    [9_000, 'correct horse'],
    [1_000, undefined],
  ] as const) {
    const learned = page.learn();
    await turns();
    t.mock.timers.tick(ms);
    if (text) slow.resolve([text]);
    await turns();
    if (text) t.mock.timers.tick(1_000);
    await learned;
    assert.ok(page.knows('correct horse'));
  }
});

test('a page that asks is not waited for: its script may answer only after this', async () => {
  for (const when of ['before', 'meanwhile']) {
    const after = Promise.withResolvers<readonly string[]>();
    const page = pageOf(after.promise);
    if (when === 'before') page.asks();
    const learned = page.learn();
    if (when === 'meanwhile') page.asks();
    await learned;
    after.resolve(['correct horse']);
    await turns();
    assert.ok(page.knows('correct horse'), `${when}: what it held is known once it is answered`);
  }
});
