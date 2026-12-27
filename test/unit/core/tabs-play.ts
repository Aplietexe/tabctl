// Random orders of what can happen to tabs.
import * as fc from 'fast-check';
import type { Logged } from '../../harness/imitation.ts';
import { orders, type Order } from './play.ts';
import { MOVES, World, type TabsCore } from './tabs-world.ts';

const moves = orders(MOVES, 50);
/** Before it starts: how many scripts have a tab, whether the person has one, and whether the program can find out which
 *  run of the browser it is in. */
const start = fc.tuple(fc.nat(2), fc.boolean(), fc.boolean());

export type Start = readonly [scripts: number, person: boolean, knows: boolean];
export function played(core: TabsCore, [scripts, person, knows]: Start, order: Order): World {
  const world = new World(core, knows);
  world.starts(scripts, person);
  for (const [name, a, b] of order) MOVES[name]?.[1](world, a, b);
  world.finish();
  return world;
}

/** Rejects if one of them breaks a promise, with the shortest order that does. */
export const playTabs = (core: TabsCore, how: fc.Parameters<unknown>) =>
  fc.assert(
    fc.property(start, moves, (before, order) => void played(core, before, order)),
    how,
  );

/** What went between the browser and the program since it last started. */
export const logsOf = (core: TabsCore, how: fc.Parameters<unknown>, look: (log: readonly Logged[]) => void) =>
  fc.assert(
    fc.property(start, moves, (before, order) => look(played(core, before, order).browser.log)),
    how,
  );
