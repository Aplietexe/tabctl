// What can happen on the screen of front-world.ts, and random orders of it.
import * as fc from 'fast-check';
import type { Win } from '../../../src/core/names.ts';
import { NONE } from '../../../src/core/names.ts';
import { REACTIONS, type Reaction, type Tab, type Window } from '../../harness/browser-imitation.ts';
import { BROWSER_APP, type Manager, type WindowManager } from '../../harness/window-manager.ts';
import { ROOT } from '../../harness/x11-imitation.ts';
import { judge } from './front-judge.ts';
import { canBeQuiet, canSend, canSet, canSwitch } from './front-twin.ts';
import { ACTORS, World } from './front-world.ts';

type Move = (world: World, a: number, b: number) => void | Promise<void>;
export type Moves = { readonly [name: string]: readonly [weight: number, move: Move] };

const with1 = <T>(all: readonly T[], at: number, then: (one: T) => void | Promise<void>): void | Promise<void> => {
  const one = all[at % all.length];
  return one === undefined ? undefined : then(one);
};
/** Most pages do nothing. */
const reaction = (b: number): Reaction => REACTIONS[Math.max(0, b - 15 + REACTIONS.length - 1)] ?? 'nothing';

/** The windows that can be seen, and all that a list of windows shows. */
const seen = ({ real }: World): readonly Win[] => real.stack.filter((win) => real.isSeen(win));
const listed = ({ real }: World): readonly Win[] => [...real.windows.keys()];
const ofApps = (world: World): readonly Win[] => listed(world).filter((win) => world.real.windows.get(win)!.app > 0);
/** The real screen and the one without agents. One of the agents' windows is only on the first one. */
const both = ({ twins: [twin], real }: World, win?: Win): readonly WindowManager[] =>
  win === undefined || twin!.has(win) ? [real, twin!.manager] : [real];
const theirs = (world: World): readonly Window[] => world.browser.windows.filter(({ win }) => world.twins[0]!.has(win));
const isOpen = ({ isSecret }: Window): boolean => !isSecret;
/** The person is in one of its windows. */
const isInBrowser = ({ browser, real }: World): boolean => browser.windows.some(({ win }) => win === real.front);
const agents = (world: World): readonly Window[] =>
  world.browser.windows.filter(({ win }) => !world.twins[0]!.has(win));
const tabs = (windows: readonly Window[]): readonly Tab[] => windows.flatMap((window) => window.tabs);
const inUse = (world: World): readonly Tab[] => tabs(world.browser.windows).filter(world.isUsed);
/** One page opened the other, or the same one opened both. What an agent does in one of them can bring any other in front. */
const rootOf = (tab: Tab): Tab => (tab.maker ? rootOf(tab.maker) : tab);
const relatedTo = (world: World, tab: Tab): readonly Tab[] =>
  tabs(world.browser.windows).filter((one) => rootOf(one) === rootOf(tab));
const own = (world: World): readonly Tab[] => tabs(world.browser.windows).filter(({ id }) => world.own.has(id));
/** In which a script can begin: those that the person can see, and what agents opened. */
const usable = (world: World): readonly Tab[] => [
  ...new Set([...tabs(theirs(world).filter(isOpen)), ...own(world).filter((tab) => !world.isUsed(tab))]),
];
/**
 * While a page asks whether it may be left, the browser brings no window in front, and one that opens then gets no letters
 * before the person clicks there (SPEC-EXTENDED.md, 18).
 */
const comesOrAsks = (world: World, who: 'person' | 'agent'): Promise<void> => world.takesTurns(NONE, who);
/**
 * One window manager puts a window that opens behind right after the one that was in front until just now, also if the person
 * put that one away (SPEC-EXTENDED.md, 18).
 */
const opensOrHides = async (world: World, who: 'person' | 'agent'): Promise<void> => {
  if (world.real.name === 'Xfwm4') await world.takesTurns(ROOT, who);
};
/** For these things that a page does the browser wants its window in front, and that is undone. All others nobody sees. */
const SEEN: readonly Reaction[] = ['back', 'again', 'link', 'tab', 'behind', 'fills', 'leaves'];
/**
 * There another page can come in front of what the person sees: over the one that does it, or where one is that it goes back
 * to (SPEC-EXTENDED.md, 18).
 */
function changes(tab: Tab, does: Reaction): readonly Window[] {
  const its = does === 'back' ? tab.maker : does === 'again' ? tab.opened : undefined;
  return [...(tab.window.front === tab ? [tab.window] : []), ...(its ? [its.window] : [])];
}
const acts =
  (how: 'presses' | 'runs'): Move =>
  (world, a, b) =>
    with1(inUse(world), a, async (tab) => {
      const { window } = tab;
      await world.takesTurns(window.win, 'agent');
      // It can show the old desktop for that before a late helper has seen that the person went to another one.
      if (world.real.name === 'KWin' && world.slow === 'helper') await world.takesTurns(ROOT, 'agent');
      // Where the person is it stays open, as one of their own would.
      const does = reaction(b) === 'menu' && window.win === world.real.front ? 'nothing' : reaction(b);
      if (does === 'leaves') await comesOrAsks(world, 'agent');
      const act = (): void => world[how](tab, does);
      const isSeen = SEEN.includes(does) || window.front.isAsking;
      return isSeen ? world.aside(changes(tab, does), act) : world.unseen(act);
    });

export const PERSON: Moves = {
  clicks: [
    12,
    (world, a, b) =>
      with1(seen(world), a, async (win) => {
        await world.takesTurns(win, 'person');
        const page = world.browser.windows.find((window) => window.win === win)?.front;
        if (page && ['back', 'again'].includes(reaction(b)))
          for (const { window } of relatedTo(world, page)) await world.takesTurns(window.win, 'person');
        if (reaction(b) === 'window') await comesOrAsks(world, 'person');
        world.clicks(win, reaction(b));
        if (!['leaves', 'message'].includes(reaction(b))) return;
        // They answer before they do anything else.
        await world.rests();
        world.clicks(win, 'answers');
      }),
  ],
  clicksBehind: [1, (world) => world.both(['clicks', NONE])],
  switches: [10, (world, _, b) => (canSwitch(world.real) ? world.both(['switches', 1 + (b % 3)]) : undefined)],
  // From a list on a panel.
  takes: [
    6,
    (world, a) =>
      with1(listed(world), a, (win) => {
        world.actsElsewhere(false);
        world.both(['wants', win]);
      }),
  ],
  goes: [
    4,
    async (world) => {
      const { real, browser } = world;
      const desk = 1 - real.desk;
      // One window manager also shows a desktop for a window there that wants to be in front, and nobody can tell which it was.
      const isOn = ({ win }: Window): boolean => real.windows.get(win)?.desk === desk;
      const there = real.name === 'KWin' ? [ROOT, ...browser.windows.filter(isOn).map(({ win }) => win)] : [];
      for (const win of there) await world.takesTurns(win, 'person');
      world.both(['goes', desk]);
    },
  ],
  minimises: [
    4,
    (world, a) =>
      with1(seen(world), a, async (win) => {
        await opensOrHides(world, 'person');
        // From a popup that has the keyboard the browser does not hear that it lost it there, also without agents.
        const isPopup = world.browser.windows.some((window) => window.win === win && window.kind === 'popup');
        if (world.real.name !== 'Openbox' || !isPopup || win !== world.real.front) world.both(['minimises', win]);
      }),
  ],
  sends: [
    2,
    (world, a, b) =>
      with1(listed(world), a, (win) => {
        if (both(world, win).every((on) => canSend(on, win, b % 2))) world.both(['sends', win, b % 2]);
      }),
  ],
  overs: [
    1,
    (world, a, b) => {
      const theirs = listed(world).filter((win) => world.twins[0]!.has(win));
      return with1(theirs, a, (win) => {
        if (both(world).every((on) => canSet(on, win, b % 2 > 0))) world.both(['sets', win, 'over', b % 2 > 0]);
      });
    },
  ],
  opensWindow: [
    2,
    async (world, _, b) => {
      await comesOrAsks(world, 'person');
      const isBehind = b > 12 && both(world).every((on) => canBeQuiet(on, BROWSER_APP));
      world.browser.opensWindow('normal', { who: 'person', isBehind, isSecret: b > 8 && b <= 12 });
    },
  ],
  opensLink: [
    3,
    async (world) => {
      await comesOrAsks(world, 'person');
      world.opensLink();
    },
  ],
  brings: [
    2,
    (world, a, b) =>
      with1(tabs(world.browser.windows), a, async (tab) => {
        // The browser does not say why it wants that one, and what an agent did in one of these pages can be the reason too.
        // The person can also do it with the keyboard alone if they are in one of its windows. Then what an agent did just
        // before is taken for the reason, and one of the agents' windows does not come (SPEC-EXTENDED.md, 18).
        const isAlone = relatedTo(world, tab).some(world.isUsed);
        const isByKeys = b % 4 === 0 && isInBrowser(world) && theirs(world).includes(tab.window);
        if (!isAlone) await comesOrAsks(world, 'person');
        else await (isByKeys ? world.waits(6_000) : world.rests());
        if (!isByKeys) world.actsElsewhere(b % 4 === 1);
        world.browser.showsTab(tab);
        world.browser.brings(tab.window, 'person');
        if (isAlone) await world.rests();
      }),
  ],
  showsTab: [2, (world, a) => with1(tabs(theirs(world)), a, (tab) => world.browser.showsTab(tab))],
  closesTab: [2, (world, a) => with1(tabs(theirs(world)), a, (tab) => world.browser.closesTab(tab))],
};
export const APPS: Moves = {
  opens: [
    3,
    (world, _, b) => {
      const [next, app] = [(Math.max(0, ...ofApps(world)) + 1) as Win, 1 + (b % 2)];
      const isQuiet = b > 11 && both(world).every((on) => canBeQuiet(on, app));
      if (ofApps(world).length < 5) world.both(['opens', next, app, isQuiet, true, false]);
    },
  ],
  closes: [2, (world, a) => with1(ofApps(world), a, (win) => world.both(['closes', win]))],
  asks: [3, (world, a) => with1(ofApps(world), a, (win) => world.both(['asks', win]))],
  marks: [1, (world, a, b) => with1(ofApps(world), a, (win) => world.both(['marks', win, b % 2 > 0]))],
  waits: [2, (world, _, b) => world.waits(b === 0 ? 130_000 : 100 * b)],
  // Where an agent works, the browser takes no more notice of that (SPEC-EXTENDED.md, 18).
  flashes: [
    1,
    (world, a) => {
      const windows = [...agents(world), ...theirs(world).filter(({ front }) => !world.isUsed(front))];
      return with1(windows, a, (window) => world.browser.flashes(window));
    },
  ],
};
/** The browser lifts its window in front while another one opens behind it, and nobody can prevent that. */
function isCovered({ real, twins: [twin], browser }: World): boolean {
  const theirs = real.stack.filter((win) => real.isSeen(win) && twin!.has(win));
  return browser.lifted?.win === real.front && theirs.at(-1) !== real.front;
}
export const AGENTS: Moves = {
  creates: [
    3,
    async (world) => {
      await opensOrHides(world, 'agent');
      return isCovered(world) ? world.creates() : world.unseen(() => world.creates());
    },
  ],
  attaches: [6, (world, a) => with1(usable(world), a, (tab) => world.unseen(() => world.attaches(tab)))],
  presses: [16, acts('presses')],
  runs: [4, acts('runs')],
  goesOut: [
    2,
    (world, a) =>
      with1(
        // A question over the page would get the keyboard.
        inUse(world).filter(({ asker }) => !asker),
        a,
        async (tab) => {
          await world.takesTurns(tab.window.win, 'agent');
          return world.unseen(() => world.goesOut(tab));
        },
      ),
  ],
  // The browser wants a window in front for a reason that nobody knows. Whoever has done nothing for that stays where they are.
  wants: [
    2,
    async (world, a) => {
      await world.rests();
      const isIn = isInBrowser(world);
      await world.waits(world.hasSigned ? 11_000 : isIn ? 6_000 : 0);
      const isUsed = ({ front }: Window): boolean => !isIn && world.isUsed(front);
      const windows = world.browser.windows.filter((one) => agents(world).includes(one) || isUsed(one));
      await with1(windows, a, (window) => world.aside([], () => world.browser.brings(window, 'agent')));
      await world.rests();
    },
  ],
  leaves: [2, (world, a) => with1(inUse(world), a, (tab) => world.unseen(() => world.leaves(tab)))],
  detaches: [
    2,
    async (world, a) => {
      // The program does that when no script has used it for so long.
      await world.waits(60_000);
      return with1(inUse(world), a, (tab) => world.unseen(() => world.detaches(tab)));
    },
  ],
  closesOwn: [2, (world, a) => with1(own(world), a, (tab) => world.closesTab(tab))],
};
/** Agents were there a moment ago, so the helper still runs. */
export const HELPER: Moves = {
  uses: [3, (world) => world.uses()],
  kills: [1, (world) => world.kills()],
};

/** So many things happen after a move and before the next one. */
const STEPS = [0, 0, 1, 2, 4, 8, 16, 32, 64, 128];
/** `slow`: the actor with that number is, or none. */
export type Order = readonly (readonly [name: string, a: number, b: number, c: number, slow?: number])[];
export function orders(moves: Moves, length: number): fc.Arbitrary<Order> {
  const weighted = Object.entries(moves).map(([name, [weight]]) => ({ weight, arbitrary: fc.constant(name) }));
  const move = fc.oneof({ withCrossShrink: true }, { weight: 1, arbitrary: fc.constant('nothing') }, ...weighted);
  const one = fc.tuple(move, fc.nat(15), fc.nat(15), fc.nat(999), fc.nat(2 * ACTORS.length - 1));
  return fc.array(one, { minLength: length, maxLength: length });
}

type Tells = ConstructorParameters<typeof World>[2];
/**
 * `isCalm`: one thing after the other. If not, agents do what they like at the same time as the person or an app. Two things
 * that those do are never at once, or nobody could say what comes of them without agents.
 */
export async function plays(
  manager: Manager,
  moves: Moves,
  order: Order,
  isCalm: boolean,
  tells?: Tells,
): Promise<World> {
  const world = new World(manager, isCalm, tells);
  await world.begins();
  try {
    for (const act of [
      ['opens', 1 as Win, 1, false, true, false],
      ['opens', 2 as Win, 2, false, true, false],
    ] as const) {
      world.both(act);
      await world.rests();
    }
    world.browser.opensWindow('normal', { who: 'person' });
    await world.rests();
    world.clicks(1 as Win);
    await world.rests();
    judge(world);
    let [isActing, before] = [false, ''];
    for (const [name, a, b, c, slow = 0] of order) {
      const move = moves[name]?.[1];
      if (!move) continue;
      const isTheirs = !(name in AGENTS || name in HELPER);
      // Nothing protects anybody from the end of one helper to the start of the next one.
      const isAlone = isCalm || [name, before].includes('kills');
      before = name;
      if (isAlone || (isActing && isTheirs)) {
        await world.rests();
        judge(world);
        isActing = false;
      }
      world.slow = ACTORS[slow - ACTORS.length];
      tells?.('---', name, a, b, c, world.slow ?? '');
      await move(world, a, b);
      await world.steps(STEPS[c % 10]!, Math.floor(c / 10));
      isActing ||= isTheirs;
    }
    await world.rests();
    judge(world);
    return world;
  } finally {
    await world.ends();
  }
}
/** Random days. If one breaks a promise, this ends with the story of the shortest one that does. */
export async function playFront(
  manager: Manager,
  moves: Moves,
  how: fc.Parameters<unknown>,
  isCalm: boolean,
  looks = (_world: World): void => {},
): Promise<void> {
  let failed: Order = [];
  const day = fc.asyncProperty(orders(moves, 40), async (order) => {
    try {
      looks(await plays(manager, moves, order, isCalm));
    } catch (error) {
      failed = order;
      throw error;
    }
  });
  try {
    await fc.assert(day, how);
  } catch (error) {
    const { message, cause } = error as Error;
    const story: string[] = [];
    const text = (one: unknown): string => (typeof one === 'string' ? one : JSON.stringify(one));
    await plays(manager, moves, failed, isCalm, (...all) => void story.push(all.map(text).join(' '))).catch(() => {});
    throw Error(`${message}\n${story.join('\n')}`, { cause });
  }
}
