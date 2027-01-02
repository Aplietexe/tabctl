// Holds the window managers of test/harness/window-manager.ts, and the X server under them, against the real ones. Both do
// the same random acts, with a rest after most of them and in a burst at times. After each rest both have to look the same,
// and what the helper of the program hears in between has to come in the same order. Those that are not installed are left out.
//
// node test/system/window-managers.ts [openbox|xfwm4|kwin …]      RUNS=200 tries that many new orders, each of 60 moves
import { spawn } from 'node:child_process';
import * as fc from 'fast-check';
import { NONE, type Win } from '../../src/core/names.ts';
import { isInstalled } from '../harness/managers.ts';
import { RealWindows } from '../harness/real-windows.ts';
import { type Act, isToldBy, onImitation, storyOf, type View, viewOf } from '../harness/window-acts.ts';
import { BROWSER_APP, type Manager, MANAGERS, managerOf, type WindowManager } from '../harness/window-manager.ts';
import { EVERY_DESK, ROOT, screenOf, Server } from '../harness/x11-imitation.ts';
import { howMany, type Order, orders } from '../unit/core/play.ts';

/** What a move means where it is made: nothing if it would do nothing there. */
type Meaning = (on: WindowManager, win: Win, other: Win, b: number) => readonly Act[];
const MOVES: { readonly [name: string]: readonly [weight: number, meaning: Meaning] } = {
  opens: [6, (on, _win, _other, b) => opens(on, b % 3, b > 11)],
  // As the program has it with a new window of the browser, and as it is if the program comes a moment too late.
  opensAway: [2, (on, _win, _other, b) => opens(on, b % 3, b > 7, false, b % 4 > 0)],
  closes: [4, (_on, win) => [['closes', win]]],
  clicks: [10, (on, win) => (on.isSeen(win) ? [['clicks', win]] : [])],
  clicksBehind: [1, () => [['clicks', NONE]]],
  switches: [12, (_on, _win, _other, b) => [['switches', 1 + (b % 3)]]],
  wants: [10, (_on, win) => [['wants', win]]],
  asks: [10, (_on, win) => [['asks', win]]],
  gives: [5, (on, win) => (on.windows.get(win)!.takesKeys ? [['gives', win]] : [])],
  givesNobody: [2, () => [['gives', NONE]]],
  lowers: [4, (_on, win) => [['lowers', win]]],
  putsUnder: [6, (on, win, other) => (win !== other && on.name !== 'Openbox' ? [['putsUnder', win, other]] : [])],
  // As the helper does it: one of the same layer that is under the other.
  putsOver: [
    2,
    ({ name, stack, windows }, win, other) =>
      name !== 'KWin' &&
      stack.indexOf(win) < stack.indexOf(other) &&
      windows.get(win)!.layer === windows.get(other)!.layer
        ? [['putsOver', win, other]]
        : [],
  ],
  minimises: [5, (_on, win) => [['minimises', win]]],
  veils: [3, (on, win) => (on.windows.get(win)!.isHidden ? [['veils', win]] : [])],
  goes: [5, (on) => [['goes', 1 - on.desk]]],
  sends: [8, (_on, win, _other, b) => [['sends', win, [0, 1, EVERY_DESK][b % 3]!]]],
  marks: [3, (on, win) => [['marks', win, !on.windows.get(win)!.calls]]],
  urges: [3, (on, win) => [['urges', win, !on.windows.get(win)!.isUrgent]]],
  overs: [2, (on, win) => [['sets', win, 'over', on.windows.get(win)!.layer !== 'over']]],
  // As the program puts a window away, which is never the one in front, and takes it back.
  sinks: [
    4,
    (on, win) =>
      win === on.front
        ? []
        : [
            ['accepts', win, false],
            ['sets', win, 'under', true],
            ['lowers', win],
          ],
  ],
  rises: [
    4,
    (_on, win) => [
      ['accepts', win, true],
      ['sets', win, 'under', false],
    ],
  ],
};
function opens(on: WindowManager, app: number, isQuiet: boolean, takesKeys = true, isUnder = false): readonly Act[] {
  const win = (Math.max(0, ...on.windows.keys()) + 1) as Win;
  return on.windows.size < 9 ? [['opens', win, app, isQuiet, takesKeys, isUnder]] : [];
}
function actsOf(on: WindowManager, [name, a, b]: Order[number]): readonly Act[] {
  const wins = [...on.windows.keys()];
  // Without any window there is nothing else to do.
  const meaning = MOVES[wins.length === 0 && name !== 'nothing' ? 'opens' : name]?.[1];
  if (!meaning) return [];
  return meaning(on, wins[a % wins.length] ?? NONE, wins[b % wins.length] ?? NONE, b);
}

// ---- all that the imitation can be by now

type Ways = readonly WindowManager[];
/** An order with more of them at once is left out from there on. */
const MOST = 20_000;
class TooMany extends Error {}
/** All from now on until it is at rest. Some of what apps ask for can be refused. */
function onwards(ways: Ways): Ways {
  const all = new Map<string, WindowManager>();
  for (let next = ways; next.length > 0;) {
    const fresh = next.filter((way) => {
      const text = textOf(way);
      return !all.has(text) && all.set(text, way);
    });
    next = fresh.filter((way) => way.isBusy).flatMap(goesOn);
    if (all.size > MOST) throw new TooMany();
  }
  return [...all.values()];
}
/** The next step of it, and what else could come of that if apps can be refused there. */
function goesOn(way: WindowManager): Ways {
  let isOpen = false;
  const steps = (saysNo: boolean): WindowManager => {
    const next = Object.assign(way.copy(), {
      saysNo() {
        isOpen = true;
        return saysNo;
      },
    });
    next.step();
    return next;
  };
  const next = steps(false);
  return isOpen ? [next, steps(true)] : [next];
}
const atRest = (ways: Ways): Ways => onwards(ways).filter((way) => !way.isBusy);

/** No other number has seven digits. */
const TIME = /\b\d{7}\b/g;
const START = 1_000_000;
/** Two are the same if this is. All that matters about times is which one is earlier. */
function textOf(way: WindowManager): string {
  const text = JSON.stringify(way, (_key, value: unknown) =>
    value instanceof Map || value instanceof Set ? [...value] : value,
  );
  const times = [...new Set(text.match(TIME))].toSorted();
  return text.replace(TIME, (time) => `time ${times.indexOf(time)}`);
}
/** Of two acts in a row the second one can come within the same ms. */
const does = (ways: Ways, [name, ...given]: Act, isFirst: boolean): Ways =>
  (isFirst ? [1] : [0, 1]).flatMap((ms) =>
    ways.map((way) => {
      const next = way.copy();
      next.server.now += ms;
      (onImitation(next)[name] as (...all: unknown[]) => void)(...given);
      return next;
    }),
  );
const seenIn = (way: WindowManager): View =>
  viewOf(screenOf(way.server.copy(), way.name), new Map([...way.windows.keys()].map((win) => [win, win])));

const short = ({ desk, front, stack, looks }: View): string => {
  const wins = stack.map((win, i) => {
    const its = looks[i]!;
    const where = its.desk === EVERY_DESK ? 'everywhere' : its.desk !== desk && 'elsewhere';
    const marks = [its.states, its.isIconic && 'iconic', where].filter(Boolean);
    return marks.length > 0 ? `${win} (${marks.join(', ')})` : win;
  });
  return `desktop ${desk}, in front ${front}, from the lowest: ${wins.join(' < ')}`;
};

/**
 * Openbox lets a window with a title bar fly to the list of windows and back. When one goes that flies, its frame goes after
 * it, and else before it.
 */
function inOneOrder(story: readonly string[], flies: (win: Win) => boolean): readonly string[] {
  const all = [...story];
  for (const [i, left] of story.entries()) {
    const win = left.split(' ')[0]!;
    if (left !== `${win} left` || all[i + 1] !== `${win} unmapped` || !flies(Number(win) as Win)) continue;
    [all[i], all[i + 1]] = [`${win} unmapped`, left];
  }
  return all;
}

let count = 0;
let cut = 0;
let hasFailed = false;
async function plays(manager: Manager, real: RealWindows, order: Order): Promise<void> {
  await real.starts(manager);
  let ways = atRest([managerOf(manager, Object.assign(new Server(), { now: START }))]);
  let before = seenIn(ways[0]!);
  const did: string[] = [];
  let since: Act[] = [];
  let known = new Map(real.all);
  const apps = new Map<Win, number>();
  const flies = (win: Win): boolean => manager === 'Openbox' && apps.get(win) !== BROWSER_APP;
  for (const [i, move] of order.entries()) {
    for (const act of actsOf(atRest(ways)[0]!, move)) {
      const isFirst = since.push(act) === 1;
      if (act[0] === 'opens') apps.set(act[1], act[2]);
      if (isFirst) {
        real.heard = [];
        for (const way of ways) way.server.toHelper = [];
      }
      await real.does(act);
      ways = onwards(does(ways, act, isFirst));
    }
    // The next one can come before the window manager is through with this one.
    if (move[2] % 4 === 3 && since.length < 2 && i + 1 < order.length) continue;
    if (since.length === 0) continue;
    const seen = await real.rests();
    count += since.length;
    did.push(since.map((act) => act.join(' ')).join(' + '));
    if (real.isOver) {
      console.log(`       ${manager} ended by itself after: ${did.slice(-3).join(', ')}`);
      return;
    }

    // Also what was closed in between.
    known = new Map([...known, ...real.all]);
    const story = inOneOrder(storyOf(real.heard, real.root, known), flies);
    const named = new Map([...known.keys()].map((win) => [win, win]));
    known = new Map(real.all);
    const all = atRest(ways).map((way) => ({
      way,
      view: seenIn(way),
      story: inOneOrder(storyOf(way.server.toHelper, ROOT, named), flies),
    }));
    const right = all.filter(
      (one) => JSON.stringify(one.view) === JSON.stringify(seen) && (since.length > 1 || isToldBy(story, one.story)),
    );
    if (right.length === 0) {
      const tells = (view: View, words: readonly string[]): string =>
        `${short(view)}${since.length > 1 ? '' : `\n         ${words.join(', ')}`}`;
      const expected = [...new Set(all.map((one) => tells(one.view, one.story)))].join('\n  or     ');
      const what = `before   ${short(before)}\nreal     ${tells(seen, story)}\nexpected ${expected}`;
      if (!hasFailed)
        console.log(`FAIL   ${manager} after ${count} acts\n${did.join(', ')}\n${what}\n       Now for a shorter way.`);
      hasFailed = true;
      throw Error(`${did.join('\n')}\n\n${what}`);
    }
    ways = right.map(({ way }) => way);
    for (const way of ways) way.server.now = START + 10 * count;
    [before, since] = [seen, []];
  }
}

async function holds(manager: Manager): Promise<void> {
  const real = await RealWindows.start();
  await fc.assert(
    fc.asyncProperty(orders(MOVES as never, 60), (order) =>
      plays(manager, real, order).catch((error: unknown) => {
        if (!(error instanceof TooMany)) throw error;
        cut++;
      }),
    ),
    { ...howMany(10), plugins: [fc.interruptAfterTimeLimit(600_000)] },
  );
  console.log(`ok     ${manager}: ${count} acts${cut > 0 ? `, and ${cut} orders were cut short` : ''}`);
  process.exit(0);
}

const wanted = process.argv.slice(2).map((one) => one.toLowerCase());
const managers = MANAGERS.filter((one) => wanted.length === 0 || wanted.includes(one.toLowerCase()));
if (managers.length === 0) throw Error(`Usage: node test/system/window-managers.ts [${MANAGERS.join('|')}]`);
if (managers.length === 1) await holds(managers[0]!);
else
  for (const one of managers)
    if (!isInstalled(one)) console.log(`       ${one} is not installed`);
    else
      spawn(process.execPath, [import.meta.filename, one], { stdio: 'inherit' }).once('exit', (code) => {
        if (code !== 0) process.exitCode = 1;
      });
