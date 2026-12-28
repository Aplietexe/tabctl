// When a page is given its input. That one gets it too early or too late is seen in browsers: test/system/browser-side/first-paint.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { Own } from '../../../src/program/relay/own.ts';
import type { Json, JsonObject } from '../../../src/shared/channel.ts';

test('only the top document on the current connection can release input', async () => {
  let context = 1;
  const own = new Own(async () => ({ executionContextId: context }));
  const draw = (name: string, executionContextId: number) =>
    own.hear(null, { name, payload: '["drawn",null]', executionContextId });
  own.start(null, true);
  const first = own.name;
  own.listen(null, 'page', true);
  await turn();
  const waiting = own.firstDrawing;
  assert.ok(waiting);
  own.start(null, true);
  own.listen(null, 'page', true);
  await turn();
  draw(first, 1);
  assert.equal(own.firstDrawing, waiting);
  own.startOver();
  context++;
  own.listen(null, 'page', true);
  await turn();
  draw(own.name, 1);
  assert.equal(own.firstDrawing, waiting);
  draw(own.name, 2);
  await waiting;
  assert.equal(own.firstDrawing, undefined);
});

test('a document says something at every moment while another one comes: all of it is heard', async () => {
  /** Each frame has one, and its place is its number. */
  const worlds: Json[] = [];
  /** Those whose function reaches us. As in the browser: by its name it is put into all that are there, but only once. */
  const heard = new Set<number>();
  let isKnown = false;
  const lost: string[] = [];
  let isSaying = false;
  const cdp = async (method: string, params: JsonObject): Promise<JsonObject> => {
    const { executionContextId: world, frameId = null } = params;
    if (method === 'Page.createIsolatedWorld') worlds.push(frameId);
    if (method === 'Runtime.removeBinding') {
      heard.clear();
      isKnown = false;
    }
    if (method === 'Runtime.addBinding' && typeof world === 'number') heard.add(world);
    if (method === 'Runtime.addBinding' && !world && !isKnown) {
      worlds.forEach((_, number) => heard.add(number));
      isKnown = true;
    }
    if (isSaying && !heard.has(0)) lost.push(method);
    return method === 'Page.createIsolatedWorld' ? { executionContextId: worlds.length - 1 } : {};
  };
  const own = new Own(cdp);
  own.start(null, true);
  own.listen(null, 'page', true);
  await turn();
  isSaying = true;
  own.listen(null, 'frame', false);
  await turn();
  assert.deepEqual([lost, [...heard]], [[], [0, 1]]);
});
