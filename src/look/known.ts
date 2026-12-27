// What an agent knows of a page that it was shown a part of: what it knew before, and in it those lines as they are now.
// Whatever else has changed is still to be told.
import type { Line, View } from './view.ts';

export function withShown(known: View, now: View, shown: ReadonlySet<Line>): View {
  const was = new Map<Line, number>();
  const left = new Map<string, number[]>();
  for (const [i, { same }] of known.entries()) {
    const places = left.get(same);
    if (places) places.push(i);
    else left.set(same, [i]);
  }
  for (const line of now) {
    const place = left.get(line.same)?.shift();
    if (place !== undefined) was.set(line, place);
  }

  const result: Line[] = [...known];
  const old = now.filter((line) => shown.has(line) && was.has(line));
  const places = old.map((line) => was.get(line) ?? 0).toSorted((a, b) => a - b);
  for (const [i, line] of old.entries()) result[places[i] ?? 0] = line;

  const stays = new Set(was.values());
  const field = new Map(known.flatMap((line, i) => (line.refs.length && !stays.has(i) ? [[line.refs.join(), i]] : [])));
  const added = new Map<Line | undefined, Line[]>();
  let above: Line | undefined;
  for (const line of now) {
    const place = was.get(line);
    if (place !== undefined) above = shown.has(line) ? line : result[place];
    if (place !== undefined || !shown.has(line)) continue;
    const before = line.refs.length ? field.get(line.refs.join()) : undefined;
    if (before !== undefined) result[before] = line;
    else added.set(above, [...(added.get(above) ?? []), line]);
  }
  return [...(added.get(undefined) ?? []), ...result.flatMap((line) => [line, ...(added.get(line) ?? [])])];
}
