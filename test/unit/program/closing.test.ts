// Closing a tab, step by step. In browsers: test/system/browser-side/questions.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Front } from '../../../src/program/front.ts';
import { Relay } from '../../../src/program/relay/relay.ts';
import type { Owner } from '../../../src/program/browser.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { until } from '../../harness/outside.ts';
import { browser } from './played.ts';

const TAB = 5 as TabId;

async function withTab(owner: Owner) {
  const { channel, heard, say } = browser();
  const relay = new Relay(channel, 'u', () => {}, new Front(channel, {}));
  const opening = relay.openTab(TAB, owner);
  const attach = heard.find((one) => 'op' in one && one.op === 'attach');
  assert.ok(attach && 'id' in attach);
  say({ reply: attach.id, result: { target: 'top' } });
  await opening;
  return { relay, heard, say };
}

test('closing an agent tab waits for its files and closes it only once', async () => {
  const { relay, heard, say } = await withTab('agents');
  const files = Promise.withResolvers<void>();
  relay.beforeClosing = () => files.promise;
  const closing = Promise.all([relay.closeTab(TAB), relay.closeTab(TAB)]);
  const closes = () => heard.filter((one) => 'op' in one && one.op === 'close');
  await new Promise((next) => setImmediate(next));
  assert.equal(closes().length, 0);
  files.resolve();
  const close = await until('the tab to close', () => closes()[0]);
  assert.ok('id' in close);
  say({ reply: close.id, result: null });
  await closing;
  assert.equal(closes().length, 1);
});

test('a tab of the person is closed, also when the browser says that it is gone before it replies', async () => {
  const { relay, heard, say } = await withTab('person');
  const closing = relay.closeTab(TAB);
  assert.ok(heard.some((one) => 'op' in one && one.give['method'] === 'Page.close'));
  say({ event: 1, is: { on: 'removed', tab: TAB } });
  await closing;
  assert.ok(!heard.some((one) => 'op' in one && one.op === 'close'));
});
