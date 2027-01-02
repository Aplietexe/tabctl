import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { namesOf } from '../../../src/core/front-names.ts';
import type { Win, WindowId } from '../../../src/core/names.ts';
import { howMany } from './play.ts';

type Names = ReadonlyMap<Win, WindowId>;
interface Made {
  readonly title: string;
  readonly isSeen: boolean;
  /** Somebody knows its name already. */
  readonly isKnown: boolean;
}

/** All ways to give each window of the extension one of the X server with its title, so that both are in the same order. */
function* ways(
  seen: readonly { window: WindowId; title: string }[],
  all: readonly (readonly [Win, string])[],
): Generator<Names> {
  const [first, ...others] = seen;
  if (!first) return yield new Map();
  for (const [i, [win, title]] of all.entries())
    if (title === first.title)
      for (const way of ways(others, all.slice(i + 1))) yield new Map([[win, first.window], ...way]);
}

void test('a window is named if there is only one way, and then rightly', () =>
  fc.assert(
    fc.property(
      fc.array(fc.record({ title: fc.constantFrom('a', 'b', 'c'), isSeen: fc.boolean(), isKnown: fc.boolean() }), {
        maxLength: 7,
      }),
      fc.boolean(),
      (made: readonly Made[], isAllSeen) => {
        const all = made.map(({ title }, i) => [(10 + 3 * i) as Win, title] as const);
        const theirs = made.map((one, i) => ({
          ...one,
          isSeen: one.isSeen || isAllSeen,
          window: (500 + 7 * i) as WindowId,
          win: all[i]![0],
        }));
        const seen = theirs.filter(({ isSeen }) => isSeen);
        const known = new Map(seen.filter(({ isKnown }) => isKnown).map(({ win, window }) => [win, window]));
        // What stands on a window can come late, and does not matter if the extension sees them all.
        const titled = seen
          .filter(({ win }) => !known.has(win))
          .map(({ window, title }) => ({
            window,
            titled: isAllSeen ? [] : all.filter(([, one]) => one === title).map(([win]) => win),
          }));
        const found = namesOf(titled.toReversed(), all.map(([win]) => win).toReversed(), known);

        const isRight = (way: Names): boolean => [...known].every(([win, window]) => way.get(win) === window);
        const possible = [...ways(seen, all)].filter(isRight);
        for (const { win, window, isSeen } of theirs) {
          const isSure = isSeen && (isAllSeen || possible.every((way) => way.get(win) === window));
          assert.equal(found.get(win), isSure ? window : undefined);
        }
      },
    ),
    howMany(2_000),
  ));

void test('nothing is named while the extension knows of a window that the X server has not any more', () => {
  const windows = [1, 2].map((window) => ({ window: window as WindowId, titled: [] }));
  assert.deepEqual(namesOf(windows, [7 as Win], new Map()), new Map());
});
