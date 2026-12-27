// What differs between two runs of the watched page, in lines a person can read.
import { IS_SLOW } from '../../harness/patience.ts';
import type { Happened, Run, Sight } from './watched.ts';

/** Lines that only one of the two has. Empty if a page could not tell them apart. */
export function differences(hand: readonly string[], agent: readonly string[]): string[] {
  const [h, a] = [new Set(hand), new Set(agent)];
  return [
    ...[...h].filter((l) => !a.has(l)).map((l) => `only by hand:    ${l.slice(0, 300)}`),
    ...[...a].filter((l) => !h.has(l)).map((l) => `only with agent: ${l.slice(0, 300)}`),
  ];
}

const MOVES = /^(pointerrawupdate|(pointer|mouse)move)$/;
const CROSSING = /^(pointer|mouse)(over|out|enter|leave)$/;

/** From the moment the mouse is over the element, or from the first key. Several movements in a row count as one. */
export function order(events: readonly Happened[], target: string): Happened[] {
  const from = events.findIndex((e) => e.on === target);
  const found: Happened[] = [];
  for (const e of from < 0 ? [] : events.slice(from)) {
    // Where the mouse came from depends on where it was before.
    if (CROSSING.test(e.type) && e.on !== target) continue;
    // Comes a moment later, sometimes only after the next key.
    if (e.type === 'selectionchange') continue;
    const group = found.slice(found.findLastIndex((f) => !MOVES.test(f.type)) + 1);
    if (MOVES.test(e.type) && group.some((f) => f.type === e.type)) continue;
    found.push(e);
  }
  return found;
}

export const steps = (events: readonly Happened[], target: string): string[] =>
  order(events, target).map((e) => (typeof e.facts.code === 'string' ? `${e.type} ${e.facts.code}` : e.type));

/** What the same events say differently, once for each difference. Leaves out what must differ between any two clicks. */
export function clashes(hand: Side, agent: Side, target: string): string[] {
  const [h, a] = [said(hand, target), said(agent, target)];
  const found = new Map<string, string[]>();
  for (const [event, facts] of h)
    for (const [key, value] of Object.entries(facts)) {
      const other = a.get(event)?.[key];
      if (!a.has(event) || other === value) continue;
      // Nothing to compare with before the first movement.
      if (key === 'movement fits' && other === undefined) continue;
      if (key === 'begins' && other === CORNER) continue;
      const what = `${key}: ${value} by hand, ${other ?? 'nothing'} with the agent`;
      found.set(what, [...(found.get(what) ?? []), event]);
    }
  return [...found].map(([what, events]) => `${what} (${events.join(', ').slice(0, 200)})`);
}

/** What one part of the page saw, and the page it is in. */
export interface Side {
  readonly seen: Sight;
  readonly page: Sight;
}

function said({ seen, page }: Side, target: string): Map<string, Record<string, string>> {
  const found = new Map<string, Record<string, string>>();
  for (const e of order(seen.events, target)) {
    const id = [e.type, e.facts.code, e.facts.data].filter((x) => typeof x === 'string').join(' ');
    const facts = Object.entries(e.facts).flatMap(([key, value]) => {
      // Where the mouse came from depends on where it was before.
      if (CROSSING.test(e.type) && /^(relatedTarget|fromElement|toElement)$/.test(key)) return [];
      const what = key === 'begins' ? begins(value, seen, page) : JSON.stringify(value);
      // A page counts as used for 5 s, which can be over before the next event.
      return [[key, IS_SLOW && key === 'active' ? what.replace('false, ever true', 'true, ever true') : what]];
    });
    if (!found.has(id)) found.set(id, Object.fromEntries(facts));
  }
  return found;
}

/** For what Chrome makes of a tab behind: ARCHITECTURE.md, "What a page could notice". */
const CORNER = 'at the corner of the window';

/** Where the page begins on the screen must fit the window it says it is in, also in a frame. */
function begins(value: unknown, sight: Sight, page: Sight): string {
  if (!Array.isArray(value)) return 'nowhere';
  const [x, y, outerWidth, outerHeight, innerWidth, innerHeight] = page.place;
  const frame = sight === page ? undefined : page.boxes['frame'];
  const [fx, fy] = frame ? [frame.x + 2, frame.y + 2] : [0, 0];
  const left = Math.round(Number(value[0]) - x - fx);
  const top = Math.round(Number(value[1]) - y - fy);
  if (left === 0 && top === 0) return CORNER;
  return `${left - (outerWidth - innerWidth)}, ${top - (outerHeight - innerHeight)} from where the window's own sizes put it`;
}

export const facts = (s: Sight): string[] => Object.entries(s.facts).map(([k, v]) => `${k} = ${v}`);

/** What the window has around the page: its tabs, its address field, its border. More by one bar at most: "… started debugging this browser". */
export function around(hand: Sight, agent: Sight): { right: boolean; seen: string } {
  const sizes = ({ place: [, , outerWidth, outerHeight, innerWidth, innerHeight] }: Sight) =>
    [outerWidth - innerWidth, outerHeight - innerHeight] as const;
  const [[hw, hh], [aw, ah]] = [sizes(hand), sizes(agent)];
  const right = aw === hw && ah >= hh && ah <= hh + 60;
  return { right, seen: `${hw}x${hh} by hand, ${aw}x${ah} with the agent` };
}

/** The headers of each kind of request, in their order. */
export function requests(run: Run): string[] {
  const seen = new Set<string>();
  return run.hits.flatMap((h) => {
    const what = `${h.method} ${h.host.replace(/:\d+$/, '')}${h.path}`;
    if (seen.has(what) || h.path === '/favicon.ico') return [];
    seen.add(what);
    const pairs = h.rawHeaders.flatMap((x, i) => (i % 2 ? [] : [[x, h.rawHeaders[i + 1] ?? ''] as const]));
    const said = pairs.filter(([name]) => !/^content-length$/i.test(name));
    return [
      `${what} has ${said.map(([name]) => name).join(', ')}`,
      ...said.map(([name, value]) => `${what} ${name}: ${value.replaceAll(run.k, '<k>')}`),
    ];
  });
}
