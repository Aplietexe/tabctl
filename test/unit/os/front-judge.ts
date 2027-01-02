// Whether the person's screen is as if no agent were there. All that can be seen has to be the same as on the screen without
// agents, and so has what comes next: a window manager remembers more than it shows.
import { NONE, type Win } from '../../../src/core/names.ts';
import { type Act, type View, viewOf } from '../../harness/window-acts.ts';
import type { WindowManager } from '../../harness/window-manager.ts';
import { screenOf, STATE } from '../../harness/x11-imitation.ts';
import { must } from '../core/broken.ts';
import { after, canSwitch, type Twin } from './front-twin.ts';
import type { World } from './front-world.ts';

/** With the windows that are there without agents too. A hidden one has no place: it comes up when it is shown. */
function seen(on: WindowManager, wins: readonly Win[]): View {
  const view = viewOf(screenOf(on.server, on.name), new Map(wins.map((win) => [win, win])));
  const all = view.stack.map((win, i) => ({ win, look: view.looks[i]! }));
  const { hidden = [], shown = [] } = Object.groupBy(all, ({ look }) =>
    look.states.includes('HIDDEN') ? 'hidden' : 'shown',
  );
  const sorted = [...hidden.toSorted((a, b) => a.win - b.win), ...shown];
  return { ...view, stack: sorted.map(({ win }) => win), looks: sorted.map(({ look }) => look) };
}
export function short({ desk, front, stack, looks }: View): string {
  const all = stack.map((win, i) => {
    const { states, isIconic, isUrgent, desk: its } = looks[i]!;
    return [win, states, isIconic && 'iconic', isUrgent && 'urgent', `on ${its}`].filter(Boolean).join(' ');
  });
  return `desktop ${desk}, in front ${front}, from the lowest ${all.join(' < ')}`;
}

/** What the person could do next. */
function* nexts(on: WindowManager): Generator<Act> {
  const switches = [1, 2].map((times) => ['switches', times] as const);
  if (canSwitch(on)) yield* switches.filter((act) => isSure(on, after(on, act).picked));
  yield ['goes', 1 - on.desk];
  if (on.front === NONE) return;
  yield ['minimises', on.front];
  yield ['closes', on.front];
}
/** Openbox and Xfwm4 go by when each window was hidden, and nobody can change that later. */
function isSure(on: WindowManager, win: Win): boolean {
  const hidden = on.used.filter((one) => !on.isSeen(one));
  return on.name === 'KWin' || !hidden.includes(win) || hidden.length === 1;
}
/** Windows of different desktops are never seen together. */
function byDesk(view: View): View {
  const all = view.stack.map((win, i) => ({ win, look: view.looks[i]! })).toSorted((a, b) => a.look.desk - b.look.desk);
  return { ...view, stack: all.map(({ win }) => win), looks: all.map(({ look }) => look) };
}

/**
 * For moments at which nobody has anything to do. Two things that came at once can have come in another order on the screen
 * without agents, and one of those has to be the same.
 */
export function judge(world: World): void {
  judgesBrowser(world);
  const real = world.real.copy();
  for (const { win, front } of world.browser.windows) if (world.isUsed(front)) unveils(real, win);
  const wrongs = world.twins.map((twin) => {
    try {
      // The person went there and left it, and now nobody can see it go. When one has gone, the next one can be the lowest.
      const next = (): Win | undefined =>
        [...real.windows.keys()].find(
          (win) => twin.has(win) && !real.server.takesKeys(win) && canGo(twin.manager, win),
        );
      for (let win = next(); win !== undefined; win = next()) twin.leaves(win);
      judgesAway(real, twin.manager);
      judgesLast(world, twin);
      comparesAll(real, twin.manager);
      return undefined;
    } catch (error) {
      return error;
    }
  });
  world.twins = world.twins.filter((_twin, i) => wrongs[i] === undefined).slice(0, 8);
  if (world.twins.length === 0) throw Error([...new Set(wrongs.map((wrong) => (wrong as Error).message))].join('\n'));
}
/** It is hidden and does not ask for attention, or can be seen only where no other window covers it. */
function canGo(on: WindowManager, win: Win): boolean {
  const { desk, isHidden, calls } = on.windows.get(win)!;
  const [lowest] = on.stack.filter((one) => on.windows.get(one)!.desk === desk && !on.windows.get(one)!.isHidden);
  return win !== on.front && ((isHidden && !calls) || win === lowest);
}
/** One that is not there without agents: it can be found, and is out of the way wherever the person looks. */
function judgesAway({ server, stack, windows, front }: WindowManager, twin: WindowManager): void {
  for (const win of windows.keys()) {
    if (twin.windows.has(win)) continue;
    const under = stack.slice(0, stack.indexOf(win)).filter((one) => twin.windows.has(one));
    const states = server.states(win);
    const calls = states.includes('DEMANDS_ATTENTION') || server.isUrgent(win);
    const isFine = !server.takesKeys(win) && !calls && win !== front;
    must(isFine && under.length === 0, `the agents' window ${win} is away`, { win, states, calls, under });
  }
}
/** An agent works there. The browser shows nothing in a window that it knows to be hidden, so there it does not know that. */
function unveils({ server, windows }: WindowManager, win: Win): void {
  const states = server.states(win);
  if (!windows.get(win)?.isHidden || states.includes('HIDDEN')) return;
  server.write(
    win,
    STATE,
    [...states, 'HIDDEN'].map((state) => `${STATE}_${state}`),
  );
  server.toManager.pop();
}
/** It knows the truth of each window, but where an agent works it believes that it has the keyboard. */
function judgesBrowser({ browser, real, isUsed, left }: World): void {
  for (const { win, front, isActive } of browser.windows)
    must(isActive === (win === real.server.focus) || (isActive && isUsed(front)), `Chrome knows where the keys go`, {
      win,
      isActive,
      keys: real.server.focus,
    });
  const { menu } = real.server;
  must(menu === NONE || browser.hasTheirMenu, 'no menu of an agent takes the next click');
  // Where the browser asks over the page whether it may do something, that has the keyboard.
  const here = browser.windows.find(({ win }) => win === real.server.focus);
  const isLeft = here?.inside === 'window' && left.has(here.front);
  must(
    menu !== NONE || !here || here.front.isAsking || isLeft || browser.typed === here.front,
    'what the person types arrives in the page in front of them',
    here && { win: here.win, inside: here.inside, waits: here.front.waits },
  );
}

/**
 * While the person is in one of Chrome's windows, that is the last one used for Chrome too. By that it decides whose pages may
 * ask something, and every extension which page is meant.
 */
function judgesLast({ browser, real }: World, twin: Twin): void {
  const { front } = twin.manager;
  twin.isInUse((win) => browser.windows.some((window) => window.win === win && window.isInUse));
  const isIn = browser.windows.some(({ win }) => win === front && win === real.front);
  must(!isIn || [front, twin.last].includes(browser.last), 'Chrome knows in which of its windows the person is', {
    front,
    last: browser.last,
    without: twin.last,
  });
}

function comparesAll(real: WindowManager, twin: WindowManager): void {
  const wins = [...twin.windows.keys()];
  const compares = (one: WindowManager, other: WindowManager, when: string): void => {
    const [is, wanted] = [one, other].map((on) => byDesk(seen(on, wins))) as [View, View];
    must(JSON.stringify(is) === JSON.stringify(wanted), `${when}\n  it is ${short(is)}\n  not   ${short(wanted)}`);
  };
  compares(real, twin, 'at rest');
  // The window manager alone, before the helper can do anything. If nobody gets the keyboard because the window manager
  // wanted to give it to a window that is away, the helper sees that and takes the one that would have it without that one.
  const away = [...real.windows.keys()].filter((win) => !twin.windows.has(win));
  const alone = after(real, ...away.map((win) => ['closes', win] as const));
  for (const act of nexts(twin)) {
    const [next, wanted] = [after(real, act), after(twin, act)];
    const isNobodys = next.front === NONE && wanted.front !== NONE;
    compares(isNobodys ? after(alone, act) : next, wanted, `after ${act.join(' ')}`);
  }
}
