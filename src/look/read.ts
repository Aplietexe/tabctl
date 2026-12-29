import { startOf } from '../shared/answer.ts';
import type { Line, View } from './view.ts';

const PART = 12_000;
const FOUND = 5_000;
const LINE = 4_000;
const REST = 1_500;

export interface Wanted {
  readonly find?: string | RegExp;
  readonly from?: string | number;
}

/** A line, or a piece of a long one: `of` is the whole, and this begins in it at `at`. */
interface Piece extends Line {
  readonly of: Line;
  readonly at: number;
}

export interface Read {
  readonly text: string;
  readonly lines: readonly Line[];
}

export function read(view: View, { find, from }: Wanted = {}): Read {
  const lines = view.flatMap(short);
  const start = from === undefined ? 0 : startAt(lines, from);
  if (start === undefined) {
    if (typeof from === 'string' && /^(?:f\d+)?e\d+$/.test(from))
      return only(`There is no ${from} on the page now. Use look(page) for fresh references.`);
    return only("Use a reference or line number for from. To search for text, use look(page, {find: 'price'}).");
  }
  if (start >= lines.length && start > 0) return only(`The page has only ${lines.length} lines now.`);
  return find === undefined ? part(lines, start) : matches(view, start ? lines[start] : undefined, find);
}

const only = (text: string): Read => ({ text, lines: [] });

function startAt(lines: View, from: string | number): number | undefined {
  if (typeof from === 'number') return Math.max(0, Math.trunc(from) - 1);
  const heading = lines.findIndex((line) => line.heading?.ref === from);
  const at = heading >= 0 ? heading : lines.findIndex((line) => line.refs.includes(from));
  return at < 0 ? undefined : at;
}

/** Cut at a space, so that no word and no reference is in two lines. */
function short(line: Line): readonly Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  do {
    const left = line.text.slice(at);
    const space = left.lastIndexOf(' ', LINE);
    const text = left.length <= LINE ? left : space > LINE / 2 ? left.slice(0, space) : startOf(left, LINE);
    const near = new Set(text.match(/\b(?:f\d+)?e\d+\b/g));
    const refs = line.refs.filter((ref) => near.has(ref));
    pieces.push({ ...line, text, refs, of: line, at, heading: at ? undefined : line.heading });
    at += text.length;
  } while (at < line.text.length);
  return pieces;
}

const NOTHING = '(This page has no text and nothing to click.)';

function part(lines: readonly Piece[], start: number): Read {
  const left = lines.slice(start);
  if (!left.length) return only(NOTHING);
  const count = size(left) <= PART ? left.length : fitting(left, PART - REST);
  const shown = left.slice(0, count);
  const text = shown.map((line) => line.text);
  if (count < left.length) text.push(rest(lines, start + count));
  // One that began before or goes on after this has not been seen.
  const last = shown.at(-1);
  const isCut = last && last.at + last.text.length < last.of.text.length;
  const whole = shown.flatMap(({ of, at }) => (at === 0 && !(isCut && of === last.of) ? [of] : []));
  return { text: text.join('\n'), lines: whole };
}

function rest(lines: View, end: number): string {
  const headings = lines
    .slice(end)
    .flatMap(({ heading }) => (heading?.ref ? [`${ellipsis(heading.title, 60)} ${heading.ref}`] : []));
  const shown = headings.slice(
    0,
    countIn(
      headings.map((heading) => heading.length + 3),
      REST - 300,
    ),
  );
  const more = headings.length > shown.length ? ` · … ${headings.length} in all` : '';
  return [
    `… ${lines.length - end} more lines. Go on with look(page, {from: ${end + 1}}) or search with look(page, {find: 'one text|another'}).`,
    ...(shown.length ? [`Headings to come, with their references for \`from\`: ${shown.join(' · ')}${more}`] : []),
  ].join('\n');
}

/** Searches the whole lines, and cuts what it found. In a line cut before, a text over the cut would be missing. */
function matches(view: View, start: Piece | undefined, find: string | RegExp): Read {
  const { where, words } = matcher(find);
  const found: string[] = [];
  const whole = new Set<Line>();
  let left = FOUND - 200;
  let count = 0;
  let shown = 0;
  let heading: Line | undefined;
  let said: Line | undefined;
  let begun = start === undefined;
  for (const line of view) {
    if (line.heading) heading = line;
    const first = line === start?.of;
    begun ||= first;
    if (!begun) continue;
    const places = where(line.text, first ? start.at : 0);
    if (!places.length) continue;
    count++;
    const above = heading && heading !== said && heading !== line ? [heading] : [];
    const group = [...above.map(({ text }) => ellipsis(text, 200)), ...around(line.text, places)];
    const length = group.reduce((sum, text) => sum + text.length + 1, 0);
    if (left < length) {
      left = 0;
      continue;
    }
    left -= length;
    shown++;
    said = heading;
    found.push(...group);
    for (const one of [...above, line]) if (group.includes(one.text)) whole.add(one);
  }
  if (!count) {
    const hint =
      typeof find === 'string' && /[\\^$*+?[\]{}]/.test(find)
        ? ' Strings match literally. For a pattern, pass a RegExp.'
        : '';
    return only(`Nothing on the page contains ${words}${start ? ' from there on' : ''}.${hint}`);
  }
  const total = `${count} ${count === 1 ? 'line matches' : 'lines match'}`;
  found.push(shown < count ? `… ${total}, the first ${shown} are above. Search for something narrower.` : `(${total})`);
  return { text: found.join('\n'), lines: [...whole] };
}

interface Place {
  readonly from: number;
  readonly to: number;
}

function matcher(find: string | RegExp): {
  readonly where: (text: string, start: number) => readonly Place[];
  readonly words: string;
} {
  const all = (text: string, pattern: RegExp, start: number): readonly Place[] => {
    // ^ means the start of what the line says.
    const indent = text.length - text.trimStart().length;
    return Array.from(text.trimStart().matchAll(pattern), (match) => {
      const from = indent + match.index;
      return { from, to: from + match[0].length };
    }).filter(({ from }) => from >= start);
  };
  if (find instanceof RegExp) {
    // With y, a search would end at the first place that does not match.
    const pattern = new RegExp(find.source, `${find.flags.replace(/[gy]/g, '')}g`);
    return { words: String(find), where: (text, start) => all(text, pattern, start) };
  }
  // The cells of a row are shown with | between them, so the text can also be meant as a whole.
  const texts = [find, ...find.split('|')].map((text) => text.trim()).filter(Boolean);
  const pattern = new RegExp(texts.length ? texts.map((text) => RegExp.escape(text)).join('|') : '(?!)', 'giu');
  return {
    words:
      texts.length > 1
        ? texts
            .slice(1)
            .map((text) => `"${text}"`)
            .join(' or ')
        : `"${find}"`,
    where: (text, start) => all(text, pattern, start),
  };
}

const WHOLE = 300;
const PLACES = 8;

export function around(text: string, places: readonly Place[]): readonly string[] {
  if (text.length <= WHOLE) return [text];
  const parts: string[] = [];
  let shown = 0;
  for (const [i, { from, to }] of places.entries()) {
    if (i && to <= shown) continue;
    if (parts.length === PLACES) {
      const more = places.length - i;
      return [...parts, `… ${more} more place${more === 1 ? '' : 's'} in this line`];
    }
    const start = Math.max(shown, from > 120 ? from - 120 : 0);
    const near = Math.min(text.length, Math.max(start + WHOLE, Math.min(to, from + WHOLE)));
    const reference = /^[^[\]"]{0,100}(?:\]\([a-z\d]+\)|" (?:f\d+)?e\d+)/.exec(text.slice(near));
    shown = near + (reference?.[0].length ?? 0);
    parts.push(`${start ? '…' : ''}${text.slice(start, shown)}${shown < text.length ? '…' : ''}`);
  }
  return parts;
}

export function beginning(view: View, max = 1500): Read {
  const lines = view.map((line) => ellipsis(line.text, 500));
  const count = countIn(
    lines.map((line) => line.length + 1),
    max - 60,
  );
  if (!lines.length) return only(NOTHING);
  const text = lines.slice(0, count);
  if (count < lines.length) text.push(`… ${lines.length - count} more lines. look(page) shows everything.`);
  return { text: text.join('\n'), lines: view.slice(0, count).filter((line, i) => line.text === lines[i]) };
}

export const ellipsis = (text: string, length: number): string =>
  text.length <= length ? text : `${startOf(text, length - 1)}…`;

const size = (lines: View) => lines.reduce((sum, line) => sum + line.text.length + 1, 0);
const fitting = (lines: View, room: number) =>
  countIn(
    lines.map((line) => line.text.length + 1),
    room,
  );

export function countIn(lengths: readonly number[], room: number): number {
  let left = room;
  const over = lengths.findIndex((length) => (left -= length) < 0);
  return over < 0 ? lengths.length : over;
}
