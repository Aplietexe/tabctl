// What an agent knows of a page that it was shown a part of: what it knew before, and in it those lines as they are now.
// Whatever else has changed is still to be told.
import type { Line, View } from './view.ts';

/** A slice of look(). Trust a run of whole lines only if a reference places it on the page. */
export function returned(lines: View, text: string): ReadonlySet<Line> {
  const shown = new Set<Line>();
  if (lines.length < 2 || (!text.includes('\n') && !text.includes('\\n'))) return shown;
  const anchors = new Map<string, number>();
  for (const [i, line] of lines.entries()) {
    if (line.refs.length) anchors.set(line.text, i);
  }
  function match(value: string): void {
    const words = value.split('\n');
    for (let i = 0; i < words.length; i++) {
      const at = anchors.get(words[i] ?? '');
      if (at === undefined) continue;
      const offset = i - at;
      let start = at;
      let end = at + 1;
      while (start > 0 && lines[start - 1]?.text === words[offset + start - 1]) start--;
      while (end < lines.length && lines[end]?.text === words[offset + end]) end++;
      if (end - start > 1) for (const line of lines.slice(start, end)) shown.add(line);
      i = offset + end - 1;
    }
  }
  match(text);
  if (text.includes('\\n')) {
    try {
      JSON.parse(text, (_, value: unknown) => {
        if (typeof value === 'string') match(value);
        return value;
      });
    } catch {
      // Ordinary text can contain a literal backslash.
    }
  }
  return shown;
}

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
