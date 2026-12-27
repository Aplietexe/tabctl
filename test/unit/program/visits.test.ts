// A page that a script opens is asked for as if the person had typed its address. The browser needs a word before each.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Visits } from '../../../src/program/relay/visits.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { browser } from './played.ts';

const TAB = 7 as TabId;

/** `answer`: the browser has done all that it was asked so far. */
function setUp() {
  const { channel, heard, say, settled } = browser();
  const visits = new Visits(channel);
  const went: string[] = [];
  const go = (page: string): Promise<JsonObject> =>
    visits.go(TAB, async () => {
      went.push(page);
      return { loaderId: page };
    });
  const answer = async (): Promise<void> => {
    await settled();
    for (const message of heard.splice(0)) if ('id' in message) say({ reply: message.id, result: null });
    await settled();
  };
  return { visits, went, go, answer };
}

test('a script ends while its page is only about to be asked for: that never goes out, and the next one does', async () => {
  const { visits, went, go, answer } = setUp();
  const first = go('first');
  visits.callOff(TAB);
  const next = go('next');
  await Promise.all([assert.rejects(first, /Nobody waits/), next, answer()]);
  assert.deepEqual(went, ['next']);
});

test('one that went out before is not held back by that', async () => {
  const { visits, went, go, answer } = setUp();
  await Promise.all([go('first'), answer()]);
  visits.callOff(TAB);
  await Promise.all([go('next'), answer()]);
  assert.deepEqual(went, ['first', 'next']);
});
