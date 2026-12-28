// When a page is given its input. That one gets it too early or too late is seen in browsers: test/system/browser-side/first-paint.test.ts
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { Own } from '../../../src/program/relay/own.ts';
import type { Json, JsonObject } from '../../../src/shared/channel.ts';

const WORLD = 5;

test('a delayed connection to the page is not evidence that it needs moving', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const listener = Promise.withResolvers<JsonObject>();
  const push = t.mock.fn(async () => {});
  const own = new Own(() => listener.promise, push);
  own.start(null, true);
  own.listen(null, 'frame', true);
  t.mock.timers.tick(1_000);
  assert.equal(push.mock.callCount(), 0);
  listener.resolve({ executionContextId: WORLD });
  await turn();
  t.mock.timers.tick(2_000);
  assert.equal(push.mock.callCount(), 1);
  // Even if the old connection's last reply arrives during the next one.
  own.listen(null, 'frame', true);
  own.start(null, true);
  await turn();
  t.mock.timers.tick(1_000);
  assert.equal(push.mock.callCount(), 1);
});

/** A page that has not drawn for so long that it gets a push, which goes on until `pushed`. */
async function inThePush() {
  mock.timers.enable({ apis: ['setTimeout'] });
  const { promise, resolve: pushed } = Promise.withResolvers<void>();
  let name: Json = null;
  let pushes = 0;
  const cdp = async (method: string, params: JsonObject): Promise<JsonObject> => {
    if (method === 'Runtime.addBinding') name = params['name'] ?? null;
    return method === 'Page.createIsolatedWorld' ? { executionContextId: WORLD } : {};
  };
  const own = new Own(cdp, () => {
    pushes++;
    return promise;
  });
  const isLetGo = async (): Promise<boolean> => {
    await turn();
    return own.firstDrawing === undefined;
  };
  own.start(null, true);
  own.listen(null, 'frame', true);
  await turn();
  mock.timers.tick(1_000);
  assert.equal(pushes, 1);
  const draw = () => own.hear(null, { name, payload: '["drawn",null]', executionContextId: WORLD });
  return { own, draw, pushed, isLetGo };
}

test('a page draws in the middle of a push: its input waits until it is back', async () => {
  const { own, draw, pushed, isLetGo } = await inThePush();
  draw();
  assert.equal(own.hasDrawn, true, 'no more pushes');
  assert.equal(await isLetGo(), false, 'it is still in the window of the person');
  pushed();
  assert.equal(await isLetGo(), true);
  mock.timers.reset();
});

test('the page has a new document when the push is over: its input waits for that one', async () => {
  const { own, draw, pushed, isLetGo } = await inThePush();
  draw();
  own.startOver();
  pushed();
  assert.equal(await isLetGo(), false);
  mock.timers.reset();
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
  const own = new Own(cdp, async () => {});
  own.start(null, true);
  own.listen(null, 'page', true);
  await turn();
  isSaying = true;
  own.listen(null, 'frame', false);
  await turn();
  assert.deepEqual([lost, [...heard]], [[], [0, 1]]);
});
