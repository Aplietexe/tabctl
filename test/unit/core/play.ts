// Random orders of what can happen in a world.
import * as fc from 'fast-check';

export type Moves<World> = {
  readonly [name: string]: readonly [weight: number, move: (world: World, a: number, b: number) => void];
};
export type Order = readonly (readonly [name: string, a: number, b: number])[];

/** Every order is long, or most of them would end before anything is going on. What does not matter for a failure becomes
 *  "nothing" when it is made simpler. */
export function orders<World>(moves: Moves<World>, length: number): fc.Arbitrary<Order> {
  const weighted = Object.entries(moves).map(([name, [weight]]) => ({ weight, arbitrary: fc.constant(name) }));
  const move = fc.oneof({ withCrossShrink: true }, { weight: 1, arbitrary: fc.constant('nothing') }, ...weighted);
  return fc.array(fc.tuple(move, fc.nat(15), fc.nat(15)), { minLength: length, maxLength: length });
}

/** Always the same orders, so that a test fails only when something changed. RUNS=100000 tries that many new ones. */
export function howMany(runs: number): { readonly numRuns: number; readonly seed?: number } {
  const wanted = process.env['RUNS'];
  return wanted === undefined ? { numRuns: runs, seed: 1 } : { numRuns: Number(wanted) };
}
