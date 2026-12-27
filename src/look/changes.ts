// What is different between two views of a page, in at most 1,500 characters.
import { movesOf } from './moves.ts';
import type { Move } from './moves.ts';
import { around, countIn, ellipsis } from './read.ts';
import type { Line, View, Weight } from './view.ts';

const LONGEST = 1_500;
const LINE = 300;
/** Of lines that only moved, this much of each and this many places are enough to know what happened. */
const SHORT = 80;
const MOVES = 5;
const ORDER: readonly Weight[] = ['message', 'dialog', 'other'];

export function changes(before: View, after: View): string | null {
  const added = without(after, before);
  const gone = without(before, after);
  const moves = movesOf(before, after);
  if (!added.length && !gone.length && !moves.length) return null;

  const stillThere = new Set(added.filter((line) => line.refs.length).map((line) => line.refs.join()));
  const removed = gone.filter((line) => !line.refs.length || !stillThere.has(line.refs.join()));
  const lines = [
    ...ORDER.flatMap((weight) => added.filter((line) => line.weight === weight)).map(
      (line) => `+ ${brief(line, gone)}`,
    ),
    ...removed.map((line) => `- ${ellipsis(line.text.trim(), LINE)}`),
  ];
  const others = lines.length;
  lines.push(...moves.slice(0, MOVES).map((move) => `~ ${told(move)}`));
  const count = countIn(
    lines.map((line) => line.length + 1),
    LONGEST - 80,
  );
  const unseenMoves = moves.slice(Math.max(0, count - others));
  const more = Math.max(0, others - count) + unseenMoves.reduce((sum, move) => sum + move.lines.length, 0);
  if (!more) return lines.join('\n');
  return [
    ...lines.slice(0, count),
    `… ${more} more changed line${more === 1 ? '' : 's'}. look(page) shows everything.`,
  ].join('\n');
}

function told({ lines, to }: Move): string {
  const [first = '', ...others] = lines.map((line) => ellipsis(line.text.trim(), SHORT));
  const last = others.at(-1);
  const now = typeof to === 'string' ? to : to.above ? `below: ${ellipsis(to.above.text.trim(), SHORT)}` : 'first';
  return last === undefined ? `${first} (now ${now})` : `${first} … ${last} (${lines.length} lines, now ${now})`;
}

/** Counts, so that a line that only moved is neither new nor gone, and one that is there twice now is new once. */
function without(lines: View, others: View): readonly Line[] {
  const left = new Map<string, number>();
  for (const { same } of others) left.set(same, (left.get(same) ?? 0) + 1);
  return lines.filter(({ same }) => {
    const count = left.get(same) ?? 0;
    if (count) left.set(same, count - 1);
    return count === 0;
  });
}

function brief(line: Line, gone: View): string {
  const text = line.text.trim();
  if (text.length <= LINE) return text;
  const starts = gone.slice(0, 20).map((old) => sharedStart(old.text.trim(), text));
  const from = Math.max(0, ...starts);
  return around(text, [{ from, to: from }]).join(' ');
}

function sharedStart(one: string, other: string): number {
  let length = 0;
  while (length < one.length && one[length] === other[length]) length++;
  return length;
}
