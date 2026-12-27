// What Playwright hears of the frames of a page, in orders that a browser brings about only now and then: back at a page
// that it had kept, and when a frame moves to a process where nobody may follow. In browsers:
// test/system/browser-side/pages.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { Frames } from '../../../src/program/relay/frames.ts';
import { Worlds } from '../../../src/program/relay/worlds.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';

const PAGE = 'page';
const FRAME = 'frame of another site';
const starts = (navigationType: string) => ['Page.frameStartedNavigating', { frameId: PAGE, navigationType }] as const;
const thePage = (type: string) =>
  ['Page.frameNavigated', { frame: { id: PAGE, url: 'http://a.test/' }, type }] as const;
const theFrame = [
  'Target.attachedToTarget',
  { sessionId: 's', targetInfo: { targetId: FRAME, type: 'iframe' } },
] as const;
const gone = ['Target.detachedFromTarget', { sessionId: 's', targetId: FRAME }] as const;

const known = ['Page.frameAttached', { frameId: FRAME, parentFrameId: PAGE }] as const;
const moves = ['Page.frameDetached', { frameId: FRAME, reason: 'swap' }] as const;

type Event = readonly [string, JsonObject];

function listening(cdp: () => Promise<JsonObject> = () => Promise.reject(Error('nobody is there'))) {
  const told: string[] = [];
  const line = { cdp, emit: (method: string) => void told.push(method.split('.')[1] ?? '') };
  const frames = new Frames(PAGE, line, new Worlds(line, () => {}));
  const hear = ([method, params]: Event, child: string | null = null): void => {
    if (method === 'Target.attachedToTarget') frames.runsApart(params, child);
    else frames.hear({ method, params, child });
  };
  return { hear, told };
}

function heard(...all: Event[]): string[] {
  const { hear, told } = listening();
  for (const one of all) hear(one);
  return told;
}

test('back to a page that the browser kept: first the page, then its frame of another site', () => {
  const back = starts('historyDifferentDocument');
  assert.deepEqual(heard(back, theFrame, thePage('BackForwardCacheRestore')), [
    'frameStartedNavigating',
    'frameNavigated',
    'attachedToTarget',
  ]);
  // it went away before Playwright knew of it
  assert.deepEqual(heard(back, theFrame, gone, thePage('BackForwardCacheRestore')), [
    'frameStartedNavigating',
    'frameNavigated',
  ]);
});

test('a frame of another site that comes at any other time is told at once', () => {
  assert.deepEqual(heard(theFrame), ['attachedToTarget']);
  assert.deepEqual(heard(starts('differentDocument'), theFrame), ['frameStartedNavigating', 'attachedToTarget']);
  // the page before is still there, and a frame in it goes to another site
  const back = starts('historyDifferentDocument');
  assert.deepEqual(heard(back, known, theFrame), ['frameStartedNavigating', 'frameAttached', 'attachedToTarget']);
  assert.deepEqual(heard(back, thePage('Navigation'), theFrame), [
    'frameStartedNavigating',
    'frameNavigated',
    'attachedToTarget',
  ]);
});

test('a frame that moves to where nobody may follow, as the one in a PDF, is told to be gone', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const heardIn = async (child: string | null, ...all: (Event | number)[]) => {
    const { hear, told } = listening();
    for (const one of [...all, 60_000])
      if (typeof one === 'number') {
        t.mock.timers.tick(one);
        await turn();
      } else hear(one, child);
    return told;
  };
  for (const child of [null, 'the frame that it is in']) {
    const told = (...then: (Event | number)[]) => heardIn(child, known, moves, ...then);
    assert.deepEqual(await told(), ['frameAttached', 'frameDetached', 'frameDetached']);
    assert.equal((await told(5_000, theFrame)).at(-1), 'attachedToTarget', 'and if one may follow later, that is told');
    // it is still the same frame in these
    assert.deepEqual(await told(500, theFrame), ['frameAttached', 'frameDetached', 'attachedToTarget']);
    assert.deepEqual(await told(500, known), ['frameAttached', 'frameDetached']);
    const navigated = ['Page.frameNavigated', { frame: { id: FRAME, parentId: PAGE } }] as const;
    assert.deepEqual(await told(500, navigated), ['frameAttached', 'frameDetached', 'frameNavigated']);
    assert.equal((await told(500, ['Page.frameDetached', { frameId: FRAME, reason: 'remove' }])).length, 3);
    assert.deepEqual(await heardIn(child, known, theFrame, moves), [
      'frameAttached',
      'attachedToTarget',
      'frameDetached',
    ]);
  }
  assert.deepEqual(await heardIn(null, known, moves, thePage('Navigation')), [
    'frameAttached',
    'frameDetached',
    'frameNavigated',
  ]);
});

test('a frame moves before the browser has finished naming the sessions in its parent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const removed of [false, true]) {
    const parent = Promise.withResolvers<JsonObject>();
    const { hear, told } = listening(() => parent.promise);
    hear(theFrame);
    hear(['Page.frameAttached', { frameId: 'inner', parentFrameId: FRAME }], 's');
    hear(['Page.frameDetached', { frameId: 'inner', reason: 'swap' }], 's');
    t.mock.timers.tick(5_000);
    await turn();
    if (removed) hear(gone);
    else hear(['Target.attachedToTarget', { sessionId: 'new', targetInfo: { targetId: 'inner' } }], 's');
    parent.resolve({});
    await turn();
    assert.deepEqual(told, [
      'attachedToTarget',
      'frameAttached',
      'frameDetached',
      removed ? 'detachedFromTarget' : 'attachedToTarget',
    ]);
  }
});
