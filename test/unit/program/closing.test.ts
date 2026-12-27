// Closing a tab, step by step. In browsers: test/system/browser-side/questions.test.ts
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Front } from '../../../src/program/front.ts';
import { Relay } from '../../../src/program/relay/relay.ts';
import type { Owner } from '../../../src/program/browser.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { browser } from './played.ts';

const TAB = 5 as TabId;

/** A browser with one tab. `loads`: when a page in it has all that belongs to it. */
async function withTab(test: TestContext, loads: Promise<unknown>, owner: Owner = 'agents') {
  const { channel, heard, say } = browser();
  const hello = { profile: 'p', vivaldi: true, userAgent: 'u', extension: 'e', version: '0', front: true };
  const relay = new Relay(channel, hello, () => {}, new Front(channel, hello, {}));
  const frame = (url: string): JsonObject => ({ id: 'top', loaderId: url, url, securityOrigin: '', mimeType: '' });
  const done: string[] = [];
  let events = 0;
  const answer = async (op: string, { method, params }: JsonObject): Promise<JsonObject> => {
    if (op === 'attach') return { target: 'top' };
    if (op === 'close') done.push('close');
    if (method === 'Page.getFrameTree') return { frameTree: { frame: frame('https://a.example/') } };
    if (method === 'Page.navigate') {
      done.push('leave');
      const came = { frame: frame('about:blank'), type: 'Navigation' };
      say({ event: ++events, is: { on: 'cdp', tab: TAB, method: 'Page.frameNavigated', params: came } });
    }
    if (method === 'Page.close') {
      done.push('close');
      say({ event: ++events, is: { on: 'removed', tab: TAB } });
    }
    if (method === 'Runtime.evaluate' && JSON.stringify(params).includes('readyState')) await loads;
    return {};
  };
  let next = 0;
  const plays = setInterval(() => {
    for (; next < heard.length; next++) {
      const asked = heard[next]!;
      if ('op' in asked) void answer(asked.op, asked.give).then((result) => say({ reply: asked.id, result }));
    }
  }, 1);
  test.after(() => clearInterval(plays));
  await relay.openTab(TAB, owner);
  return { done, close: () => relay.closeTab(TAB) };
}

test('a tab is closed only when the blank page in it has all that belongs to it', async (t) => {
  const loads = Promise.withResolvers<void>();
  const { done, close } = await withTab(t, loads.promise);
  const closing = close();
  await sleep(150);
  assert.deepEqual(done, ['leave']);
  loads.resolve();
  await closing;
  assert.deepEqual(done, ['leave', 'close']);
});

test('a blank page that never has it does not keep the tab open', async (t) => {
  const { done, close } = await withTab(t, new Promise(() => {}));
  await close();
  assert.deepEqual(done, ['leave', 'close']);
});

test('a tab of the person is closed, also when the browser says that it is gone before it replies', async (t) => {
  const { done, close } = await withTab(t, Promise.resolve(), 'person');
  await close();
  assert.deepEqual(done, ['close']);
});
