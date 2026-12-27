// What Playwright hears of the frames of a page, in orders that a browser brings about only now and then: back at a page
// that it had kept, and when a frame moves to a process where nobody may follow. In browsers:
// test/system/browser-side/pages.test.ts
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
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

/** What Playwright hears when the browser says this. A number: so many ms pass. */
function heard(...all: (readonly [string, JsonObject] | number)[]): string[] {
  return heardIn(null, ...all);
}
function heardIn(child: string | null, ...all: (readonly [string, JsonObject] | number)[]): string[] {
  const told: string[] = [];
  mock.timers.enable({ apis: ['setTimeout'] });
  const line = {
    cdp: () => Promise.reject(Error('nobody is there')),
    emit: (method: string) => void told.push(method.split('.')[1] ?? ''),
  };
  const frames = new Frames(PAGE, line, new Worlds(line, () => {}));
  for (const one of all)
    if (typeof one === 'number') mock.timers.tick(one);
    else if (one[0] === 'Target.attachedToTarget') frames.runsApart(one[1], child);
    else frames.hear({ method: one[0], params: one[1], child });
  mock.timers.reset();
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

test('a frame that moves to where nobody may follow, as the one in a PDF, is told to be gone', () => {
  for (const child of [null, 'the frame that it is in']) {
    const told = (...then: Parameters<typeof heard>) => heardIn(child, known, moves, ...then, 60_000);
    assert.deepEqual(told(), ['frameAttached', 'frameDetached', 'frameDetached']);
    assert.deepEqual(told(5_000, theFrame).at(-1), 'attachedToTarget', 'and if one may follow later, that is told');
    // it is still the same frame in these
    assert.deepEqual(told(500, theFrame), ['frameAttached', 'frameDetached', 'attachedToTarget']);
    assert.deepEqual(told(500, ['Page.frameDetached', { frameId: FRAME, reason: 'remove' }]).length, 3);
    assert.deepEqual(heardIn(child, known, theFrame, moves, 60_000), [
      'frameAttached',
      'attachedToTarget',
      'frameDetached',
    ]);
  }
  assert.deepEqual(heard(known, moves, thePage('Navigation'), 60_000), [
    'frameAttached',
    'frameDetached',
    'frameNavigated',
  ]);
});
