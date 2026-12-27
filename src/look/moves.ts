import type { Line, View } from './view.ts';

export interface Move {
  readonly lines: View;
  readonly to: { readonly above: Line | undefined } | 'further in' | 'less far in';
}

interface Side {
  readonly lines: View;
  readonly places: ReadonlyMap<string, readonly number[]>;
  readonly stays: ReadonlyMap<number, number>;
}
type Pair = readonly [now: number, before: number];

export function movesOf(before: View, after: View): readonly Move[] {
  const pairs = staying(before, after);
  const was = { lines: before, places: placesOf(before), stays: new Map(pairs.map(([i, place]) => [place, i])) };
  const now = { lines: after, places: placesOf(after), stays: new Map(pairs) };
  const moved = moving(was, now);
  const depth = (line: Line | undefined): number => (line ? line.text.length - line.text.trimStart().length : 0);
  const deeper = (i: number): number => depth(after[i]) - depth(before[now.stays.get(i) ?? -1] ?? after[i]);
  return [
    ...runs(
      after,
      (i) => moved.has(i),
      // Those that also changed places among each other did not move as one.
      (i) => (moved.get(i) ?? 0) > (moved.get(i - 1) ?? 0),
      (above) => ({ above }),
    ),
    // In the same order they can still be in something else than before, such as a point of another list.
    ...runs(
      after,
      (i) => deeper(i) > 0,
      always,
      () => 'further in',
    ),
    ...runs(
      after,
      (i) => deeper(i) < 0,
      always,
      () => 'less far in',
    ),
  ];
}
const always = (): boolean => true;

/**
 * About the most lines that are in the same order. First of those that are there once. Then between these, from both ends,
 * and of what is left the first with the first.
 */
function staying(before: View, after: View): readonly Pair[] {
  const all: Pair[] = [];
  const isSame = (i: number, place: number): boolean => after[i]?.same === before[place]?.same;
  let [i, place] = [0, 0];
  const end: Pair = [after.length, before.length];
  for (const next of [...rising(sameIn(before, after, true)), end]) {
    let [endI, endPlace] = next;
    while (i < endI && place < endPlace && isSame(i, place)) all.push([i++, place++]);
    while (i < endI && place < endPlace && isSame(endI - 1, endPlace - 1)) all.push([--endI, --endPlace]);
    const between = sameIn(before.slice(place, endPlace), after.slice(i, endI), false);
    for (const [n, at] of rising(between)) all.push([i + n, place + at]);
    if (next !== end) all.push(next);
    [i, place] = [next[0] + 1, next[1] + 1];
  }
  return all;
}

/** Each line of now with the one of before that says the same, the second with the second. `once`: only if there is no second. */
function sameIn(before: View, after: View, once: boolean): readonly Pair[] {
  const [was, now] = [placesOf(before), placesOf(after)];
  const pairs = [...now].flatMap(([same, all]) => {
    const places = was.get(same) ?? [];
    if (once && (all.length > 1 || places.length > 1)) return [];
    return all.slice(0, places.length).map((i, nth): Pair => [i, places[nth] ?? 0]);
  });
  return pairs.toSorted(([one], [other]) => one - other);
}

function moving(was: Side, now: Side): ReadonlyMap<number, number> {
  const from = loose(was, now);
  return new Map(
    [...loose(now, was)].flatMap(([same, to]) => {
      const { sure = [], unsure = [] } = from.get(same) ?? {};
      const places = [...sure, ...unsure];
      const count = Math.min(places.length, to.sure.length + to.unsure.length);
      const moved = count - Math.min(unsure.length, to.unsure.length);
      return [...to.sure, ...to.unsure].slice(0, moved).map((i, nth): Pair => [i, places[nth] ?? 0]);
    }),
  );
}

/**
 * Those that are not at their place, by what they say. Of several that say the same nobody knows which one is which. One
 * that went with a line that is gone, or came with a new one, is unsure: mostly a row went and another came, each with its
 * button. But where such a line went and another of that kind came, two have changed places.
 */
function loose(here: Side, there: Side): ReadonlyMap<string, { readonly sure: number[]; readonly unsure: number[] }> {
  const count = ({ places }: Side, { same }: Line): number => places.get(same)?.length ?? 0;
  const isRepeated = (line: Line): boolean =>
    count(here, line) > 0 && count(there, line) > 0 && count(here, line) + count(there, line) > 2;
  const opposite = gaps(there);
  const all = new Map<string, { readonly sure: number[]; readonly unsure: number[] }>();
  for (const [above, gap] of gaps(here)) {
    const isOther = gap.some(([, line]) => count(here, line) > count(there, line));
    const isSwapped = opposite.get(here.stays.get(above) ?? FIRST)?.some(([, line]) => isRepeated(line));
    for (const [i, line] of gap) {
      const { sure, unsure } = all.get(line.same) ?? { sure: [], unsure: [] };
      all.set(line.same, { sure, unsure });
      (isOther && !isSwapped && isRepeated(line) ? unsure : sure).push(i);
    }
  }
  return all;
}

function gaps({ lines, stays }: Side): ReadonlyMap<number, readonly (readonly [number, Line])[]> {
  const all = new Map<number, [number, Line][]>();
  let above = FIRST;
  for (const [i, line] of lines.entries())
    if (stays.has(i)) above = i;
    else {
      const gap = all.get(above) ?? [];
      all.set(above, gap);
      gap.push([i, line]);
    }
  return all;
}
const FIRST = -1;

function placesOf(lines: View): ReadonlyMap<string, readonly number[]> {
  return Map.groupBy(lines.keys(), (i) => lines[i]?.same ?? '');
}

function runs(
  lines: View,
  isMoved: (at: number) => boolean,
  joins: (at: number) => boolean,
  to: (above: Line | undefined) => Move['to'],
): readonly Move[] {
  const moves: { readonly lines: Line[]; readonly to: Move['to'] }[] = [];
  for (const [i, line] of lines.entries()) {
    if (!isMoved(i)) continue;
    if (i > 0 && isMoved(i - 1) && joins(i)) moves.at(-1)?.lines.push(line);
    else moves.push({ lines: [line], to: to(lines[i - 1]) });
  }
  return moves;
}

/** The longest row of these in which both numbers rise. The first one does already. */
function rising(pairs: readonly Pair[]): readonly Pair[] {
  /** For each length, where the row of that length ends that ends lowest. */
  const ends: number[] = [];
  const previous: (number | undefined)[] = [];
  for (const [i, [, number]] of pairs.entries()) {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((pairs[ends[middle] ?? 0]?.[1] ?? 0) < number) low = middle + 1;
      else high = middle;
    }
    previous.push(ends[low - 1]);
    ends[low] = i;
  }
  const row: Pair[] = [];
  for (let i = ends.at(-1); i !== undefined; i = previous[i]) row.push(pairs[i] ?? [0, 0]);
  return row.toReversed();
}
