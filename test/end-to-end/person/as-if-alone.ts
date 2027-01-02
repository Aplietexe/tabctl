// The person's screen is as it would be without agents. Two screens with the same windows are asked: a person does the same
// on both, whatever comes to their mind, and agents do whatever comes to theirs on one of them. The other has none. Nothing
// here knows what a window manager or Chrome makes of it. The other screen does.
import { execFile, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { SOON_MS } from '../../harness/patience.ts';
import { note } from '../../harness/record.ts';
import { Bench } from '../support/bench.ts';
import { find } from '../support/browser.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { page } from '../support/site/kit.ts';
import type { Display } from '../support/system.ts';
import { sleep, until } from '../support/wait.ts';
import { anything, WORKPLACE } from './anything.ts';

const FOR_MS = 60_000;
/** What an agent opens can have the keyboard until that is known (SPEC.md, "What you may notice"). */
const SHORT_MS = 100;
const PICTURES = path.join(import.meta.dirname, '../../../test-results');
const SEED = Number(process.env.TABCTL_TEST_SEED ?? Math.floor(Math.random() * 2 ** 31));

/** The same number gives the same person. */
class Dice {
  #state: number;
  constructor(seed: number) {
    this.#state = seed;
  }
  roll(below: number): number {
    this.#state = (Math.imul(this.#state ^ (this.#state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    return ((this.#state ^ (this.#state >>> 13)) >>> 0) % below;
  }
  one = <T>(all: readonly T[]): T => all[this.roll(all.length)]!;
}

interface Seen {
  readonly id: number;
  /** Nothing for one that is not the person's. */
  readonly name: string | undefined;
  readonly title: string;
  readonly desktop: number;
  readonly is: readonly string[];
  readonly place: readonly [left: number, top: number, width: number, height: number];
}
interface Looks {
  readonly desktop: number;
  readonly front: string;
  /** The lowest first. */
  readonly windows: readonly Seen[];
  /** What the person typed, by the app that got it. */
  readonly typed: readonly string[];
  readonly picture: Picture;
}

const isOn = ({ place: [left, top, width, height] }: Seen, x: number, y: number, margin: number): boolean =>
  x > left - margin && x < left + width + margin && y > top - margin && y < top + height + margin;
const isShown = ({ is, desktop }: Seen, shown: number): boolean =>
  !is.includes('HIDDEN') && (desktop === shown || desktop < 0);

/** Xfwm4 has no order to tell as long as there is one window. */
const READS = `xprop -root _NET_CURRENT_DESKTOP _NET_ACTIVE_WINDOW; echo "order $(xprop -root _NET_CLIENT_LIST_STACKING)";
  all=$(xprop -root _NET_CLIENT_LIST); echo "all $all"; xwininfo -root -tree;
  for w in $(echo "$all" | grep -o '0x[0-9a-f]*'); do
    echo is $w $(xprop -id $w _NET_WM_DESKTOP _NET_WM_STATE); echo edges $w $(xprop -id $w _GTK_FRAME_EXTENTS);
    echo manager $w $(xprop -id $w WM_STATE); done`;
const numbers = (text = ''): number[] => (text.match(/0x[\da-f]+/g) ?? []).map(Number);

/** All that is on the screen. */
interface Picture {
  /** As `xwd` writes it. */
  readonly file: Buffer;
  readonly width: number;
  readonly height: number;
  readonly at: (x: number, y: number) => number;
}
async function pictureOf(name: string): Promise<Picture> {
  const options = { env: { ...process.env, DISPLAY: name }, encoding: 'buffer', maxBuffer: 2 ** 25 } as const;
  // It fails if a window goes while it looks.
  const taken = await until('a picture', () =>
    promisify(execFile)('xwd', ['-root', '-silent'], options).catch(() => null),
  );
  const said = (at: number): number => taken.stdout.readUInt32BE(4 * at);
  const [width, height, isHighFirst, bits, line] = [said(4), said(5), said(7), said(11), said(12)];
  const [points, bytes] = [taken.stdout.subarray(taken.stdout.length - line * height), bits / 8];
  // With windows of two kinds on the screen it writes 3 bytes for a point and otherwise 4, of which one is empty.
  const at = (x: number, y: number): number => {
    const start = y * line + x * bytes;
    return isHighFirst ? points.readUIntBE(start + bytes - 3, 3) : points.readUIntLE(start, 3);
  };
  return { file: taken.stdout, width, height, at };
}

/** One of the two. Its windows have the same names on both. */
class Screen {
  readonly bench: Bench;
  readonly display: Display;
  readonly #names = new Map<number, string>();
  readonly #apps = new Map<string, Awaited<ReturnType<Display['otherApp']>>>();
  readonly chrome = new Map<string, number>();
  /** So many letters each had when both screens were the same. */
  readonly #had = new Map<string, number>();
  #opened = 0;

  constructor(bench: Bench) {
    [this.bench, this.display] = [bench, bench.display!];
  }

  async called(name: string, title = name): Promise<void> {
    const ids = await until(name, () => this.display.xdotool('search', '--name', `^${title}`));
    this.#names.set(Number(ids.split('\n').at(-1)), name);
  }
  id = (name: string): string => String([...this.#names].find(([, one]) => one === name)?.[0]);
  /** The window that is there from the start. */
  async callsFirst(name: string): Promise<void> {
    const first = await until('the first window', async () => (await this.looks()).windows[0]);
    this.#names.set(first.id, name);
    this.chrome.set(name, Number(await this.bench.witness.browser(`chrome.windows.getAll().then(([w]) => w.id)`)));
  }

  async opensApp(left: number, top: number): Promise<void> {
    const name = `App ${++this.#opened}`;
    const app = await this.display.otherApp();
    this.#names.set(Number(app.id), name);
    this.#apps.set(name, app);
    await this.display.xdotool('windowmove', app.id, String(left), String(top));
  }
  closesApp(name: string): void {
    this.#apps.get(name)?.[Symbol.dispose]();
    this.#apps.delete(name);
  }
  typed = (): readonly string[] =>
    [...this.#apps].map(([name, app]) => `${name} got: ${app.typed().slice(this.#had.get(name) ?? 0)}`);
  /** The window that has the keyboard then. The window manager has some of its own for when no app gets the keys. */
  hasKeys(at: number, { windows }: Looks): string {
    const window = this.display.focus.findLast((one) => one.at <= at)?.window;
    const seen = windows.find(({ id }) => id === window);
    return seen ? (seen.name ?? seen.title) : 'nothing';
  }

  async opensWindow(name: string, left: number, url: string): Promise<void> {
    const place = js({ url, left, top: 0, width: 650, height: 550 });
    this.chrome.set(
      name,
      Number(await this.bench.witness.browser(`chrome.windows.create(${place}).then((w) => w.id)`)),
    );
    await this.called(name);
    await this.display.xdotool('windowmove', '--sync', this.id(name), String(left), '40');
  }

  /** All windows as they were at first, one after the other. */
  async startsAgain(): Promise<void> {
    await this.display.xdotool('key', 'Escape');
    await this.display.xdotool('set_desktop', '0');
    for (const { id, name, is, title } of (await this.looks()).windows.toSorted((a, b) => a.id - b.id)) {
      if (name === undefined && !title.includes("Agents' window")) this.wmctrl('-i', '-c', String(id));
      if (name === undefined) continue;
      for (const state of is.filter((one) => !/HIDDEN|DEMANDS/.test(one)))
        this.wmctrl('-i', '-r', String(id), '-b', `remove,${state.toLowerCase()}`);
      await this.display.xdotool('set_desktop_for_window', String(id), '0');
      await this.display.xdotool('windowactivate', String(id));
      await sleep(50);
    }
    for (const [name, app] of this.#apps) this.#had.set(name, app.typed().length);
  }
  wmctrl = (...args: string[]): void =>
    void spawnSync('wmctrl', args, { env: { ...process.env, DISPLAY: this.display.name } });

  async looks(): Promise<Looks> {
    const env = { ...process.env, DISPLAY: this.display.name };
    const [{ stdout }, picture] = await Promise.all([
      promisify(execFile)('sh', ['-c', READS], { env }),
      pictureOf(this.display.name),
    ]);
    const line = (start: string): string | undefined => stdout.split('\n').find((one) => one.startsWith(start));
    const shown = Number(/\d+$/.exec(line('_NET_CURRENT_DESKTOP') ?? '')?.[0]);
    const [front = 0] = numbers(line('_NET_ACTIVE_WINDOW'));
    const order = numbers(line('order '));
    const windows = (order.length ? order : numbers(line('all '))).flatMap((id): Seen[] => {
      const hex = `0x${id.toString(16)}`;
      const [, desktop, states = ''] =
        new RegExp(`^is ${hex} _NET_WM_DESKTOP\\(CARDINAL\\) = (\\d+)(?: _NET_WM_STATE\\(ATOM\\) =(.*))?`, 'm').exec(
          stdout,
        ) ?? [];
      const [, title = '', width, height, left, top] =
        new RegExp(`^ +${hex} (.*): \\(.*\\) +(\\d+)x(\\d+)\\S+ +\\+(-?\\d+)\\+(-?\\d+)`, 'm').exec(stdout) ?? [];
      if (desktop === undefined || left === undefined) return [];
      // Chrome has a shadow around its windows in some, and it is as wide as it likes.
      const edges =
        /= ([\d, ]+)$/
          .exec(line(`edges ${hex} `) ?? '')?.[1]
          ?.split(', ')
          .map(Number) ?? [];
      const [atLeft = 0, atRight = 0, over = 0, under = 0] = edges;
      const is = states
        .replaceAll('_NET_WM_STATE_', '')
        .split(',')
        .map((one) => one.trim())
        .filter((one) => one && one !== 'FOCUSED' && one !== 'HIDDEN');
      // While an agent works in a minimised window its own state does not say so (SPEC-EXTENDED.md, 18). The window manager
      // knows, and says the same of all on other desktops.
      const isPutAway = [shown, 2 ** 32 - 1].includes(Number(desktop)) && !is.includes('SHADED');
      const isHidden = isPutAway ? /Iconic/.test(line(`manager ${hex} `) ?? '') : states.includes('HIDDEN');
      if (isHidden) is.push('HIDDEN');
      return [
        {
          id,
          name: this.#names.get(id),
          title,
          desktop: Number(desktop) | 0,
          is: is.toSorted(),
          place: [
            Number(left) + atLeft,
            Number(top) + over,
            Number(width) - atLeft - atRight,
            Number(height) - over - under,
          ],
        },
      ];
    });
    return {
      desktop: shown,
      front: front ? (this.#names.get(front) ?? 'another window') : 'nothing',
      typed: this.typed(),
      windows,
      picture,
    };
  }
}

/**
 * Something else is over an app of the person's on one of the two. Frames are for the window manager to draw, and what a
 * page looks like in which an agent works nobody can say.
 */
function drawnOver(here: Looks, there: Looks): readonly string[] {
  const shown = here.windows.filter((one) => one.name !== undefined && isShown(one, here.desktop));
  return shown.flatMap((app, i) => {
    // Of one that is rolled up only the frame is there.
    if (!app.name!.startsWith('App') || app.is.includes('SHADED')) return [];
    const [left, top, width, height] = app.place;
    const over = shown.slice(i + 1);
    const [xs, ys]: [number[], number[]] = [[], []];
    for (let y = Math.max(0, top); y < Math.min(here.picture.height, top + height); y++)
      for (let x = Math.max(0, left); x < Math.min(here.picture.width, left + width); x++) {
        if (here.picture.at(x, y) === there.picture.at(x, y) || over.some((one) => isOn(one, x, y, 40))) continue;
        xs.push(x);
        ys.push(y);
      }
    if (!xs.length) return [];
    const [first, last] = [Math.min, Math.max].map((f) => [xs, ys].map((all) => all.reduce((a, b) => f(a, b))));
    return [`over ${app.name} something is drawn: from ${String(first)} to ${String(last)}, ${xs.length} points`];
  });
}

/** What the person sees of their windows, one thing on each line. */
function view({ desktop, front, windows, typed }: Looks): readonly string[] {
  const theirs = windows.filter(({ name }) => name !== undefined);
  const shown = theirs.filter((one) => isShown(one, desktop)).map(({ name }) => name);
  const each = theirs
    .map(({ name, desktop: on, place, is }) => `${name}: on ${on} at ${place.join(' ')} ${String(is)}`)
    .toSorted();
  return [`desktop: ${desktop}`, `in front: ${front}`, `from low to high: ${shown.join(' < ')}`, ...each, ...typed];
}
/** Nobody asked for those, so they are under all that the person has. */
function covering({ desktop, windows }: Looks): readonly string[] {
  const shown = windows.filter((one) => isShown(one, desktop));
  const lowest = shown.findIndex(({ name }) => name !== undefined);
  const over = lowest < 0 ? [] : shown.slice(lowest).filter(({ name }) => name === undefined);
  return over.map(({ title, place, is }) => `over all of theirs: ${title} at ${place.join(' ')} ${String(is)}`);
}
/** Window managers that move or resize a window with the keys go by where the mouse was a moment ago. */
const ROUNDED = 10;
/** Nothing when they are the same. */
function differences([seenHere, there]: readonly Looks[]): readonly string[] {
  const here = { ...seenHere!, windows: seenHere!.windows.map((one) => rounded(one, there!)) };
  const [seen, alone] = [view(here), view(there!)];
  const without = (all: readonly string[], others: readonly string[]): string[] =>
    all.filter((one) => !others.includes(one));
  const others = [...without(seen, alone), ...without(alone, seen).map((one) => `alone ${one}`)];
  // If the windows are not the same, the picture is not either.
  return [...covering(here), ...others, ...(others.length ? [] : drawnOver(here, there!))];
}
function rounded(one: Seen, { windows }: Looks): Seen {
  const other = windows.find(({ name }) => name !== undefined && name === one.name);
  const isNear = other?.place.every((edge, i) => Math.abs(edge - one.place[i]!) <= ROUNDED);
  return isNear ? { ...one, place: other!.place } : one;
}

/** They went somewhere else than on the other screen, for longer than a moment. */
function keysElsewhere(screens: Screens, looks: readonly Looks[], since: number): readonly string[] {
  const now = Date.now();
  const changes = screens.flatMap(({ display }) => display.focus.map(({ at }) => at)).filter((at) => at > since);
  const moments = [since, ...changes, now].toSorted((a, b) => a - b);
  let from = since;
  const all = moments.slice(1).flatMap((until, i) => {
    const [here, there] = screens.map((screen, which) => screen.hasKeys(moments[i]!, looks[which]!));
    if (here === there) from = until;
    return until - from > SHORT_MS ? [`for ${until - from} ms the keys went to ${here} and not to ${there}`] : [];
  });
  return all.slice(-1);
}

type Act = readonly [what: string, does: (screen: Screen) => Promise<unknown>];
const MODIFIERS = ['alt', 'super', 'ctrl+alt', 'shift+alt', 'ctrl', 'shift+super'];
const KEYS = [
  'Tab',
  'Escape',
  'space',
  'Left',
  'Right',
  'Up',
  'Down',
  'd',
  'm',
  ...[1, 2, 3, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => `F${n}`),
];
const EDGE = 15;
const STATES = ['above', 'below', 'sticky', 'shaded', 'fullscreen', 'maximized_vert,maximized_horz'];

/** What the person does meanwhile. They type after each thing. */
type Phase = 'anything' | 'also what a new window ends' | 'only typing';

/** Anything that one can do to windows: with the mouse anywhere, with keys, from a taskbar, and through Chrome. */
function anyAct(dice: Dice, looks: Looks, extra: readonly Seen[], phase: Phase): Act {
  if (phase === 'only typing') return ['nothing', async () => undefined];
  const names = looks.windows.flatMap(({ name }) => name ?? []).toSorted();
  const name = dice.one(names);
  const chrome = dice.one(names.filter((one) => one.startsWith('Window')));
  const x = (what: string, args: (id: string) => readonly string[]): Act => [
    `${what} ${name}`,
    (at) => at.display.xdotool(...args(at.id(name))).catch(() => undefined),
  ];
  const wmctrl = (what: string, args: (id: string) => string[]): Act => [
    `${what} ${name}`,
    async (at) => at.wmctrl(...args(at.id(name))),
  ];
  const apps = names.filter((one) => one.startsWith('App'));
  const all: readonly (readonly [number, () => Act])[] = [
    [
      6,
      () => {
        const [left, top] = [5 + dice.roll(1390), 5 + dice.roll(990)];
        const at = (y: number): Seen | undefined =>
          looks.windows.findLast((one) => isShown(one, looks.desktop) && isOn(one, left, y, 0));
        // Only the lower half of a page is empty for certain.
        const isFull = (y: number): boolean => {
          const { name: its = '', place = [0, 0, 0, 0] } = at(y) ?? {};
          return its.startsWith('Window') && y < place[1] + place[3] / 2;
        };
        const down = isFull(top) ? Math.round(top + at(top)!.place[3] / 2) : top;
        // An agents' window there is another thing to click on. At an edge a click can begin to resize.
        const isExtra = !at(down) && extra.some((one) => isOn(one, left, down, 60));
        const isEdge = looks.windows.some((one) => isOn(one, left, down, EDGE) !== isOn(one, left, down, -EDGE));
        if (isFull(down) || isExtra || isEdge) return ['nothing', async () => undefined];
        // The menus of window managers have the titles of all windows in them, and those are not the same on both.
        const [button, ...then] = dice.one([['1'], ['1'], ['1'], ['1'], ['2', 'key', 'Escape']]);
        return [
          `click ${button} at ${left}, ${down}`,
          (at) => at.display.xdotool('mousemove', String(left), String(down), 'click', button!, ...then),
        ];
      },
    ],
    [
      5,
      () => {
        const times = 1 + dice.roll(3);
        return [
          `alt+Tab ${times}`,
          async ({ display }) => {
            await display.xdotool('keydown', 'alt');
            for (let i = 0; i < times; i++) {
              // Faster than a person KWin counts them wrong.
              await sleep(40);
              await display.xdotool('key', 'Tab');
            }
            await sleep(40);
            await display.xdotool('keyup', 'alt');
          },
        ];
      },
    ],
    [
      3,
      () => {
        const keys = `${dice.one(MODIFIERS)}+${dice.one(KEYS)}`;
        return [keys, (at) => at.display.xdotool('key', keys)];
      },
    ],
    [1, () => ['Escape', (at) => at.display.xdotool('key', 'Escape')]],
    [
      4,
      () => {
        // Taskbars have the windows of the desktop that is shown. `xdotool` changes the desktop for others.
        const isThere = looks.windows.some((one) => one.name === name && [looks.desktop, -1].includes(one.desktop));
        return isThere
          ? x('takes from the taskbar', (id) => ['windowactivate', id])
          : ['nothing', async () => undefined];
      },
    ],
    [2, () => x('minimises', (id) => ['windowminimize', id])],
    [1, () => x('brings back', (id) => ['windowmap', id])],
    [1, () => x('lowers', (id) => ['windowlower', id])],
    [2, () => ((to) => x(`sends to desktop ${to}:`, (id) => ['set_desktop_for_window', id, to]))(String(dice.roll(2)))],
    [
      3,
      () =>
        ((to): Act => [`goes to desktop ${to}`, (at) => at.display.xdotool('set_desktop', to)])(String(dice.roll(2))),
    ],
    [
      2,
      () =>
        ((state) => wmctrl(`changes ${state} of`, (id) => ['-i', '-r', id, '-b', `toggle,${state}`]))(dice.one(STATES)),
    ],
    // Any new window ends that in some, also one of the agents'.
    [
      phase === 'anything' ? 0 : 1,
      () => ((is) => wmctrl(`shows only the desktop, ${is}:`, () => ['-k', is]))(dice.one(['on', 'off', 'off'])),
    ],
    [
      3,
      () => [
        `comes through Chrome to ${chrome}`,
        (at) =>
          at.bench.witness.browser(`chrome.windows.update(${at.chrome.get(chrome)}, { focused: true }).then(() => 1)`),
      ],
    ],
    [
      1,
      () => [
        'follows a link in another app',
        async (at) => {
          const { folder, env } = at.bench.browser.settings;
          const came = at.bench.site.hits.length;
          await promisify(execFile)(find(), [`--user-data-dir=${folder}`, `${at.bench.site.url}/link?k=start`], {
            env,
          });
          await until('the link to open', () => at.bench.site.hits.slice(came).some(({ path: of }) => of === '/link'));
        },
      ],
    ],
    [
      1,
      () => {
        const [left, top] = [dice.roll(800), dice.roll(600)];
        return ['opens an app', (at) => at.opensApp(left, top)];
      },
    ],
    [
      1,
      () =>
        apps.length < 2
          ? ['nothing', async () => undefined]
          : ((app): Act => [`closes ${app}`, async (at) => at.closesApp(app)])(dice.one(apps)),
    ],
  ];
  const heap = all.flatMap(([many, act]) => Array.from({ length: many }, () => act));
  return dice.one(heap)();
}

export const asIfAlone = set('as-if-alone', {
  options: { atOnce: 1, quiet: true },
  pages: {
    '/window': (hit) => page(String(hit.query.get('name')), WORKPLACE),
    '/works': page('Works', WORKPLACE),
    '/opened': page('Opened', WORKPLACE),
    '/link': page('Link', ''),
  },
  checks: [check(`the person's screen is as if no agent were there`, isAsIfAlone, { within: 2 * FOR_MS + 120_000 })],
});

/** The one with agents, and the other. */
type Screens = readonly [Screen, Screen];
const both = <T>(screens: Screens, does: (screen: Screen) => Promise<T>): Promise<T[]> =>
  Promise.all(screens.map(does));

async function isAsIfAlone(t: Test): Promise<void> {
  if (!t.bench.display) return;
  const alone = await Bench.start({ folder: path.join(t.bench.folder, 'alone'), headless: false }, asIfAlone);
  try {
    const screens: Screens = [new Screen(t.bench), new Screen(alone)];
    const [hidden] = await both(screens, async (screen) => {
      const { bench, display } = screen;
      await screen.callsFirst('Window 0');
      await display.xdotool('set_num_desktops', '2');
      const url = (name: string): string => `${bench.site.url}/window?name=${name}&k=start`;
      await screen.opensWindow('Window 1', 0, url('Window 1'));
      await screen.opensWindow('Window 2', 700, url('Window 2'));
      await screen.opensApp(100, 450);
      await screen.opensApp(700, 500);
      const [first] = bench.persons;
      if (first) bench.noLongerUntouched(first.id);
      return first?.id;
    });
    // Its window comes behind all others, and nothing happens in it for now.
    const opened = await t.run(`await page.goto(${js(`${t.bench.site.url}/works?k=start`)}); return 'done'`);
    t.has(opened.rest, /done/, 'an agent has a page of its own');
    await holds(t, 'while no agent does anything', screens, FOR_MS / 4, 'also what a new window ends');
    const tabs = (await t.witness.tabs()).filter(({ title }) => title.startsWith('Window')).map(({ id }) => id);
    const works = [undefined, undefined, hidden, ...tabs].map((tab) =>
      t.run(
        anything(1.5 * FOR_MS, `${t.bench.site.url}/works?k=start`),
        tab === undefined ? {} : { tab: `here/chrome:${tab}` },
      ),
    );
    // Whatever happens to their windows now, it is not because of them.
    await holds(t, 'while five agents work and the person types', screens, FOR_MS / 2, 'only typing');
    await holds(t, 'while five agents work', screens, FOR_MS, 'anything');
    for (const work of works) t.has((await t.end(await work)).rest, /done/, 'the agents went on meanwhile');
  } finally {
    await alone.stop();
  }
}

/** After a difference both start again with all windows in the same order, so that one run finds more than one. */
async function holds(t: Test, during: string, screens: Screens, ms: number, phase: Phase): Promise<void> {
  const dice = new Dice(SEED);
  const did: string[] = [];
  const found: string[] = [];
  let looks = await both(screens, (screen) => screen.looks());
  const settles = async (): Promise<boolean> => {
    const start = Date.now();
    do {
      await sleep(SHORT_MS);
      looks = await both(screens, (screen) => screen.looks());
    } while (differences(looks).length && Date.now() - start < SOON_MS / 2);
    return differences(looks).length === 0;
  };
  const differs = async (what: readonly string[]): Promise<boolean> => {
    for (const one of what) note('person', `sees a difference: ${one}`);
    for (const { id, name, title } of looks[0]!.windows) note('person', `0x${id.toString(16)} is ${name ?? title}`);
    found.push(`after ${js(did.slice(-6))}\n  ${what.join('\n  ')}`);
    mkdirSync(PICTURES, { recursive: true });
    for (const [i, { picture }] of looks.entries())
      writeFileSync(
        path.join(PICTURES, `as-if-alone ${SEED} ${during} ${found.length} ${i ? 'alone' : 'here'}.xwd`),
        picture.file,
      );
    for (let tries = 0; tries < 5; tries++) {
      await both(screens, (screen) => screen.startsAgain());
      if (await settles()) return true;
    }
    return false;
  };
  for (const end = Date.now() + ms; Date.now() < end;) {
    const extra = looks[0]!.windows.filter(({ name }) => name === undefined);
    const [what, does] = anyAct(dice, looks[1]!, extra, phase);
    did.push(what);
    note('person', what);
    await both(screens, does);
    if (!(await settles())) {
      if (await differs(differences(looks))) continue;
      break;
    }
    const since = Date.now();
    await both(screens, (screen) => screen.display.xdotool('type', '--delay', '30', 'abc'));
    await sleep(dice.roll(300));
    looks = await both(screens, (screen) => screen.looks());
    const wrong = keysElsewhere(screens, looks, since);
    if (wrong.length && !(await differs(wrong))) break;
  }
  note('person', `did ${did.length} things`);
  t.is(did.length > ms / 1500, `the person did a lot ${during}`, did.length);
  t.is(
    found.length === 0,
    `${found.length} of ${did.length} things ended otherwise ${during} (TABCTL_TEST_SEED=${SEED})`,
    found.slice(0, 5).join('\n'),
  );
}
