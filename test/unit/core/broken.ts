/** What the core did breaks one of its promises. */
export class Broken extends Error {}
export function must(holds: boolean, promise: string, about?: object): asserts holds {
  if (!holds) throw new Broken(`${promise}${about ? ` ${JSON.stringify(about)}` : ''}`);
}
