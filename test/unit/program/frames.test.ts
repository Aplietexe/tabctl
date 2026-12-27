// What Playwright hears of the frames of a page that Chrome had kept, when the tab goes back to it. In browsers:
// test/system/browser-side/pages.test.ts, where only a slow computer leaves time between the browser's words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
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

/** What Playwright hears when the browser says this. */
function heard(...all: (readonly [string, JsonObject])[]): string[] {
  const told: string[] = [];
  const line = {
    cdp: () => Promise.reject(Error('nobody is there')),
    emit: (method: string) => void told.push(method.split('.')[1] ?? ''),
  };
  const frames = new Frames(PAGE, line, new Worlds(line, () => {}));
  for (const [method, params] of all)
    if (method === 'Target.attachedToTarget') frames.runsApart(params, null);
    else frames.hear({ method, params, child: null });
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
  const known = ['Page.frameAttached', { frameId: FRAME, parentFrameId: PAGE }] as const;
  const back = starts('historyDifferentDocument');
  assert.deepEqual(heard(back, known, theFrame), ['frameStartedNavigating', 'frameAttached', 'attachedToTarget']);
  assert.deepEqual(heard(back, thePage('Navigation'), theFrame), [
    'frameStartedNavigating',
    'frameNavigated',
    'attachedToTarget',
  ]);
});
