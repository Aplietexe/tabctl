// Random orders of what can happen to jobs.
import * as fc from 'fast-check';
import { MOVES, World, type JobsCore } from './jobs-world.ts';
import { orders } from './play.ts';

/** Rejects if one of them breaks a promise, with the shortest order that does. */
export const playJobs = (core: JobsCore, how: fc.Parameters<unknown>) =>
  fc.assert(
    fc.property(orders(MOVES, 60), (order) => {
      const world = new World(core);
      for (const [name, a, b] of order) MOVES[name]?.[1](world, a, b);
      world.finish();
    }),
    how,
  );
