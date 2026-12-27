// Random orders of what can happen while machines are updated.
import * as fc from 'fast-check';
import { orders } from './play.ts';
import { MOVES, World, type RolloutCore } from './rollout-world.ts';

/** Rejects if one of them breaks a promise, with the shortest order that does. */
export const playRollout = (core: RolloutCore, how: fc.Parameters<unknown>) =>
  fc.assert(
    fc.property(orders(MOVES, 60), (order) => {
      const world = new World(core);
      world.begins(NONE);
      for (const [name, a, b] of order) MOVES[name]?.[1](world, a, b);
      world.finish();
    }),
    how,
  );
const NONE = -1;
