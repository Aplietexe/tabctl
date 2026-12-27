// Tabs that are being connected, and what happens to that when the browser cuts the connection or somebody gives up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { Connecting } from '../../../src/program/connecting.ts';
import type { TabId } from '../../../src/shared/names.ts';

const TAB = 7 as TabId;

/** Each time that a tab is connected, its page waits until it is told of over that connection. */
function start() {
  const waiting: ((page: Page) => void)[] = [];
  let connections = 0;
  const connecting = new Connecting({
    connect: () => {
      connections++;
      return new Promise((done) => waiting.push(done));
    },
    again: () => {
      connections++;
    },
  });
  return { connecting, connections: () => connections, tell: (page: Page) => waiting.shift()?.(page) };
}

test('a tab that is cut while it is being connected is connected once more, whoever asks for it', async () => {
  const { connecting, connections, tell } = start();
  const first = connecting.connect(TAB, 'agents');
  connecting.cut(TAB);
  const second = connecting.connect(TAB, 'agents');
  assert.equal(connections(), 2);
  const page = {} as Page;
  tell(page);
  assert.deepEqual([await first, await second], [page, page]);
});

test('one that is connected, or that was let go of, is left alone when it is cut', async () => {
  const { connecting, connections, tell } = start();
  const first = connecting.connect(TAB, 'agents');
  tell({} as Page);
  await first;
  connecting.cut(TAB);
  const second = connecting.connect(TAB, 'agents');
  assert.equal(connecting.stop(TAB, Error('let go')), true);
  await assert.rejects(second, /let go/);
  connecting.cut(TAB);
  assert.equal(connections(), 2);
  assert.equal(connecting.stop(TAB, Error('let go')), false);
});
