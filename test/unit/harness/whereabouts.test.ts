// The judge of the person's whereabouts, held against histories that are written by hand.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Front, stayOf } from '../../harness/whereabouts.ts';

const LIMITS = { soon: 1_000, short: 100, arrives: 500 };
const fronts = (...all: readonly (readonly [at: number, window: string])[]): Front[] =>
  all.map(([at, window]) => ({ at, window }));
const clicks = { what: 'clicks in the page', at: 1_000, to: ['page'], until: 3_000 };

test('a person who gets where they went and stays there is right', () => {
  assert.deepEqual(stayOf(fronts([0, 'app'], [1_030, 'page']), clicks, LIMITS), {
    what: 'clicks in the page',
    home: 'page',
    came: 30,
    away: [],
  });
  assert.equal(stayOf(fronts([0, 'page']), clicks, LIMITS).came, 0, 'they were there already');
});

test('a window of somebody else for a moment is no fault, and for longer it is', () => {
  const moment = stayOf(fronts([0, 'page'], [2_000, 'popup'], [2_100, 'page']), clicks, LIMITS);
  assert.deepEqual([moment.wrong, moment.away], [undefined, [{ window: 'popup', at: 2_000, ms: 100 }]]);
  const long = stayOf(fronts([0, 'page'], [2_000, 'popup'], [2_101, 'page']), clicks, LIMITS);
  assert.equal(long.wrong, 'popup was in front for 101 ms');
  const both = fronts([0, 'page'], [2_000, 'popup'], [2_060, 'another'], [2_120, 'page']);
  assert.equal(stayOf(both, clicks, LIMITS).wrong, 'popup was in front for 120 ms', 'two of them are one time away');
});

test('whoever never gets there, gets there late or is taken away again is wronged', () => {
  const wrong = (...all: readonly (readonly [number, string])[]) => stayOf(fronts(...all), clicks, LIMITS).wrong;
  assert.equal(wrong([0, 'app']), 'never got there: app is in front');
  assert.equal(wrong([0, 'app'], [2_500, 'page']), 'got there after 1500 ms');
  assert.equal(wrong([0, 'app'], [1_010, 'page'], [1_200, 'app']), 'was taken to app');
  assert.equal(wrong([0, 'app'], [1_010, 'page'], [2_850, 'popup']), 'was taken to popup');
  assert.equal(wrong([0, 'app'], [1_010, 'page'], [2_950, 'popup']), undefined, 'the next act came in that moment');
});

test('whoever goes on at once can still have been on the way', () => {
  const stay = (until: number) => stayOf(fronts([0, 'app'], [1_200, 'popup']), { ...clicks, until }, LIMITS);
  assert.deepEqual([stay(1_500).home, stay(1_500).wrong], [undefined, undefined]);
  assert.equal(stay(1_501).wrong, 'never got there: app is in front');
  const taken = stayOf(fronts([0, 'page'], [1_100, 'popup']), { ...clicks, until: 1_400 }, LIMITS);
  assert.equal(taken.wrong, 'was taken to popup', 'they had got there');
});

test('with a list of windows any of them will do, but they stay in one', () => {
  const switches = { ...clicks, what: 'switches', to: ['page', 'app'] };
  const stay = stayOf(fronts([0, 'app'], [1_020, 'list'], [1_200, 'page']), switches, LIMITS);
  assert.deepEqual([stay.home, stay.came, stay.wrong], ['page', 200, undefined]);
  assert.equal(stayOf(fronts([0, 'app'], [1_200, 'agents']), switches, LIMITS).wrong, 'was taken to agents');
});

test('with such a list they are where they were longest, and not in what came for a moment at the end', () => {
  const switches = { ...clicks, what: 'switches', to: ['page', 'app'] };
  const moment = stayOf(fronts([0, 'page'], [1_100, 'app'], [2_950, 'page']), switches, LIMITS);
  assert.deepEqual([moment.home, moment.wrong], ['app', undefined]);
  const long = stayOf(fronts([0, 'page'], [1_100, 'app'], [2_850, 'page']), switches, LIMITS);
  assert.deepEqual([long.home, long.wrong], ['app', 'page was in front for 150 ms']);
});
