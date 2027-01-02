// Holds the imitation of Chrome (test/harness/browser-imitation.ts) against the real one. Both do the same random acts, on a
// screen with the same window manager, with a rest after each. Then an extension has to have heard the same on both, the
// same windows have to have been wanted in front, and both have to look the same.
//
// node test/system/chrome-imitation.ts [openbox|xfwm4|kwin]      RUNS=20 tries that many new orders, each of 25 moves
import * as fc from 'fast-check';
import { NONE, type Win } from '../../src/core/names.ts';
import { type BrowserAct, nextWin } from '../harness/browser-acts.ts';
import { type Reaction, REACTIONS, type Tab } from '../harness/browser-imitation.ts';
import { agrees, type Any, Imitated, short, type Step } from '../harness/imitated-browser.ts';
import { RealWindows } from '../harness/real-windows.ts';
import type { Act } from '../harness/window-acts.ts';
import { BROWSER_APP, MANAGERS, type Manager } from '../harness/window-manager.ts';
import { howMany, type Order, orders } from '../unit/core/play.ts';
import { RealBrowser, SCREEN } from './real-browser.ts';

// ---- what can happen

/** What a move means where it is made: nothing if it would do nothing there. */
type Meaning = (on: Imitated, win: Win, a: number, b: number) => Any | undefined;
const ofBrowser = (on: Imitated): readonly Win[] =>
  [...on.all].flatMap(([name, win]) => (on.manager.windows.get(win)?.app === BROWSER_APP ? [name] : []));
const seenByAll = (on: Imitated): readonly Win[] => ofBrowser(on).filter((win) => !on.window(win).isSecret);
const normals = (on: Imitated): readonly Win[] => seenByAll(on).filter((win) => on.window(win).kind === 'normal');
const pick = <T>(all: readonly T[], at: number): T | undefined => all[at % all.length];
const with1 = <T, Found>(one: T | undefined, then: (one: T) => Found): Found | undefined =>
  one === undefined ? undefined : then(one);
const reaction = (b: number): Reaction => REACTIONS[Math.max(0, b - 15 + REACTIONS.length - 1)] ?? 'nothing';
const isRoom = (on: Imitated): boolean => ofBrowser(on).length < 6;
/** Not known: two questions at once, and what the browser brings back when a tab comes and no normal window is there. */
const canReact = (on: Imitated, { window, asker }: Tab, does: Reaction): boolean =>
  (does !== 'window' || isRoom(on)) &&
  (does !== 'leaves' || !asker) &&
  (does !== 'tab' || window.kind === 'normal' || normals(on).length > 0);
const MOVES: { readonly [name: string]: readonly [weight: number, meaning: Meaning] } = {
  opensWindow: [
    3,
    (on, _, a, b) => {
      const isSecret = b > 13;
      return isRoom(on)
        ? ['opensWindow', a % 3 === 2 && !isSecret ? 'popup' : 'normal', b > 9 && !isSecret, isSecret]
        : undefined;
    },
  ],
  opensLink: [3, (on) => (normals(on).length > 0 ? ['opensLink'] : undefined)],
  addsTab: [
    2,
    (on, _, a, b) =>
      normals(on).length > 0 ? with1(pick(seenByAll(on), a), (win) => ['addsTab', win, b > 11]) : undefined,
  ],
  showsTab: [2, (on, _, a) => with1(pick(on.tabs(), a), (tab) => ['showsTab', on.tabNumber(tab)])],
  closesTab: [2, (on, _, a) => (on.tabs().length > 1 ? ['closesTab', on.tabNumber(pick(on.tabs(), a)!)] : undefined)],
  movesTab: [
    2,
    (on, _, a, b) =>
      with1(pick(normals(on), b), (to) =>
        with1(
          pick(
            on.tabs().filter(({ window }) => window.kind === 'normal'),
            a,
          ),
          (tab) => ['movesTab', on.tabNumber(tab), to],
        ),
      ),
  ],
  partsTab: [
    2,
    (on, _, a, b) =>
      isRoom(on) && normals(on).length > 0
        ? with1(pick(on.tabs(), a), (tab) => ['partsTab', on.tabNumber(tab), b > 9])
        : undefined,
  ],
  brings: [3, (on, _, a) => with1(pick(seenByAll(on), a), (win) => ['brings', win])],
  closesWindow: [1, (on, _, a) => (seenByAll(on).length > 1 ? ['closesWindow', pick(seenByAll(on), a)!] : undefined)],
  flashes: [2, (on, _, a, b) => with1(pick(seenByAll(on), a), (win) => ['flashes', win, b < 8])],
  presses: [
    12,
    (on, _, a, b) =>
      with1(pick(on.tabs(), a), (tab) =>
        canReact(on, tab, reaction(b)) ? ['presses', on.tabNumber(tab), reaction(b)] : undefined,
      ),
  ],
  clicksPage: [
    6,
    (on, _, a, b) =>
      with1(
        pick(
          ofBrowser(on).filter((win) => on.manager.isSeen(on.all.get(win)!)),
          a,
        ),
        (win) =>
          canReact(on, on.window(win).front, reaction(b))
            ? ['clicksPage', win, on.window(win).isSecret ? 'nothing' : reaction(b)]
            : undefined,
      ),
  ],
  believes: [5, (on, _, a) => with1(pick(ofBrowser(on), a), (win) => ['believes', win])],
  doubts: [1, (on, _, a) => with1(pick(ofBrowser(on), a), (win) => ['doubts', win])],
  learns: [1, (on, _, a) => with1(pick(ofBrowser(on), a), (win) => ['learns', win])],
  opens: [
    2,
    (on, _, _a, b) => {
      const win = nextWin(on.all, on.names);
      const apps = [...on.all.keys()].filter((one) => !ofBrowser(on).includes(one));
      return apps.length < 3 ? ['opens', win, 1 + (b % 2), false, true, false] : undefined;
    },
  ],
  clicks: [
    6,
    (on, _, a) => {
      const apps = [...on.all.keys()].filter(
        (one) => !ofBrowser(on).includes(one) && on.manager.isSeen(on.all.get(one)!),
      );
      return with1(pick(apps, a), (win) => ['clicks', win]);
    },
  ],
  wants: [4, (_, win) => ['wants', win]],
  minimises: [2, (_, win) => ['minimises', win]],
  goes: [1, (on) => ['goes', 1 - on.manager.desk]],
  sends: [1, (_, win, _a, b) => ['sends', win, b % 2]],
};

let count = 0;
async function plays(manager: Manager, real: RealWindows, order: Order): Promise<void> {
  await real.starts(manager);
  const browser = await RealBrowser.start(real);
  const did: string[] = [];
  try {
    let steps: readonly Step[] = [];
    for (const [name, a, b] of order) {
      const { one } = await Imitated.after(manager, steps);
      const wins = [...one.all.keys()];
      const next = MOVES[name]?.[1](one, pick(wins, a) ?? NONE, a, b);
      if (!next) continue;
      // Until somebody answers that question, the page does nothing any more.
      const acts: readonly Any[] = next.at(-1) === 'leaves' ? [next, ['answers']] : [next];
      for (const act of acts) {
        await (act[0] in browser.acts ? browser.does(act as BrowserAct) : real.does(act as Act));
        const seen = await browser.rests();
        did.push(act.join(' '));
        count++;
        const found = await agrees(manager, steps, act, seen);
        if (found instanceof Set)
          throw Error(`${did.join('\n')}\n\nreal     ${short(seen)}\nexpected ${[...found].join('\n  or     ')}`);
        steps = found as readonly Step[];
      }
    }
  } finally {
    await browser.stop();
  }
}

const [wanted = 'openbox'] = process.argv.slice(2).map((one) => one.toLowerCase());
const manager = MANAGERS.find((one) => one.toLowerCase() === wanted);
if (!manager) throw Error(`Usage: node test/system/chrome-imitation.ts [${MANAGERS.join('|')}]`);
const real = await RealWindows.start(SCREEN);
await fc.assert(
  fc.asyncProperty(orders(MOVES as never, 25), (order) => plays(manager, real, order)),
  { ...howMany(3), plugins: [fc.interruptAfterTimeLimit(600_000)] },
);
console.log(`ok     ${manager}: ${count} acts`);
process.exit(0);
