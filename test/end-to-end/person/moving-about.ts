import { PATIENCE_MS, SOON_MS } from '../../harness/patience.ts';
import { note } from '../../harness/record.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import type { Display } from '../support/system.ts';
import { page } from '../support/site/kit.ts';
import { happens, sleep, until } from '../support/wait.ts';

const FOR_MS = 30_000;
const ALONE_MS = 15_000;
/** A window that a page opens or focuses has the keyboard until that is known, and can get a letter (SPEC.md, "What you may notice"). */
const SHORT_MS = 100;

const COUNTS = `<button id="count" onclick="this.textContent++">0</button>`;
const one = <T>(all: readonly T[]): T => all[Math.floor(Math.random() * all.length)]!;

const AGENTS = {
  clicks: `await page.click('#count')`,
  opens: `
    const id = ['#window', '#tab', '#later'][Math.floor(Math.random() * 3)];
    const [opened] = await Promise.all([page.waitForEvent('popup'), page.click(id)]);
    await sleep(Math.random() * 200); if (id === '#window') await page.click('#again');
    await sleep(Math.random() * 200); await opened.close()`,
  /** In the tab in front of the person's window. Chrome wants that window for the first two, and can want it for the last. */
  shows: `
    const what = ['confirm("x")', 'print()', 'location.reload()', 'count.click()'][Math.floor(Math.random() * 4)];
    await page.evaluate((what) => void setTimeout(what, 50), what);
    await sleep(100 + Math.random() * 400); await page.click('#count')`,
};
const ANSWERS = `page.on('dialog', async (one) => { await sleep(Math.random() * 200); await one.accept() });`;
const again = (code: string): string =>
  `for (const end = Date.now() + ${FOR_MS}; Date.now() < end;) { ${code}; await sleep(Math.random() * 250) } return 'done'`;

interface Place {
  readonly id: string;
  readonly at: readonly [number, number];
  readonly window?: number;
}

class Person {
  readonly #display: Display;
  readonly #t: Test;
  readonly #theirs: readonly Place[];
  readonly #far: string;
  #home: string;
  readonly did: string[] = [];
  missed = 0;

  constructor(t: Test, display: Display, theirs: readonly Place[], far: string) {
    [this.#t, this.#display, this.#theirs, this.#far] = [t, display, theirs, far];
    this.#home = theirs[0]!.id;
  }

  async goes(): Promise<void> {
    const to = one(this.#theirs);
    const all = this.#theirs.map(({ id }) => id);
    const x = this.#display;
    const chromes = this.#theirs.filter(({ window }) => window !== undefined);
    await one([
      () => this.#judge(`clicks in ${to.id}`, [to.id], () => x.click(...to.at)),
      () => this.#judge(`clicks in ${to.id}`, [to.id], () => x.click(...to.at)),
      () => this.#judge(`takes ${to.id} from a list`, [to.id], () => x.xdotool('windowactivate', to.id)),
      () => {
        const { id, window } = one(chromes);
        const asks = `chrome.windows.update(${window}, { focused: true }).then(() => 1)`;
        return this.#judge(`clicks on a notification of ${id}`, [id], () => this.#t.witness.browser(asks));
      },
      async () => {
        const left = this.#home;
        const others = all.filter((id) => id !== left);
        await this.#judge(`minimises ${left}`, others, () => x.xdotool('windowminimize', left));
        await this.#judge(`takes ${left} from a list`, [left], () => x.xdotool('windowactivate', left));
      },
      async () => {
        const app = await x.otherApp();
        await this.#judge(`opened ${app.id}`, [app.id], async () => {});
        await this.#judge(`closes ${app.id}`, all, async () => app[Symbol.dispose]());
      },
      async () => {
        await this.#judge('goes to the other desktop', [this.#far], () => x.xdotool('set_desktop', '1'));
        await this.#judge('comes back', all, () => x.xdotool('set_desktop', '0'));
      },
    ])();
  }

  async #judge(what: string, fits: readonly string[], act: () => Promise<unknown>): Promise<void> {
    this.did.push(what);
    note('person', what);
    const { focus } = this.#display;
    const start = focus.length - 1;
    await act();
    const isIn = (window: string): boolean => fits.includes(window);
    const isThere = (): boolean => isIn(String(focus.at(-1)!.window));
    if (!(await happens(isThere, SOON_MS / 4))) {
      this.missed++;
      const theirs = this.#theirs.map(({ id }) => id).filter((id) => id !== fits[0] && fits[0] !== this.#far);
      for (const id of [...theirs, fits[0]!]) await this.#display.xdotool('windowactivate', id);
    }
    await until(`${what}, and is there`, isThere, SOON_MS, 5);
    // The window manager can choose a second time, when the one that the person was in last comes back.
    if (fits.length > 1) await sleep(SHORT_MS);
    const there = focus.slice(start).findLastIndex(({ window }) => isIn(String(window))) + start;
    const home = (this.#home = String(focus[there]!.window));
    await sleep(Math.random() * 400);
    await this.#display.xdotool('type', '--delay', '30', 'abc');
    await sleep(Math.random() * 200);
    const since = [...focus.slice(there), { window: -1, at: Date.now() }];
    const away = since.slice(0, -1).map(({ window, at }, i) => ({ window, ms: since[i + 1]!.at - at }));
    const wrong = away.filter(({ window, ms }) => String(window) !== home && ms > SHORT_MS);
    this.#t.is(wrong.length === 0, 'the person stays where they went', { home, away, did: this.did.slice(-6) });
  }
}

/** None of these asks the window manager for a window in front. So whoever does is not the person. */
const wanders = (x: Display, places: readonly (readonly [number, number])[], apps: readonly string[]) => [
  () => x.click(...one(places)),
  () => x.xdotool('keydown', 'alt', 'key', '--repeat', one(['1', '2', '3']), 'Tab', 'keyup', 'alt'),
  () => x.xdotool('getactivewindow', 'windowminimize'),
  // Back from being minimised.
  () => x.xdotool('windowmap', one(apps)),
  () => x.xdotool('set_desktop', one(['0', '1'])),
  () => x.xdotool('getactivewindow', 'set_desktop_for_window', one(['0', '1'])),
];

export const movingAbout = set('moving-about', {
  options: { atOnce: 1, quiet: true },
  pages: {
    '/ash': page('Ash', ''),
    '/birch': page('Birch', COUNTS),
    '/hidden': page('Hidden', COUNTS),
    '/agents': (hit) => {
      const opens = (path: string, more: string) => `window.open('${path}?k=${hit.k}', ''${more})`;
      return page(
        'Works',
        `<button id="tab" onclick="${opens('/tab', '')}">Tab</button>
         <button id="later" onclick="setTimeout(() => ${opens('/tab', '')}, 80)">Later</button>
         <button id="window" onclick="last = ${opens('/window', `, 'left=900,top=700,width=300,height=200'`)}">Window</button>
         <button id="again" onclick="setTimeout(() => last.focus(), 80)">Again</button>`,
      );
    },
    '/tab': page('Tab', ''),
    '/window': page('Window', ''),
  },
  checks: [
    check(
      'the person stays where they went, whatever agents do',
      async (t) => {
        const { display } = t.bench;
        if (!display) return;
        const start = (await t.witness.tab(t.bench.persons[0]!.id))!.windowId;
        await t.witness.browser(`chrome.windows.update(${start}, { state: 'minimized' }).then(() => 1)`);
        const opens = async (path: string, left: number, hidden?: string) => {
          const window = Number(await t.witness.browser('chrome.windows.create().then((w) => w.id)'));
          const place = js({ left, top: 0, width: 650, height: 550 });
          await t.witness.browser(`chrome.windows.update(${window}, ${place}).then(() => 1)`);
          const behind = hidden === undefined ? undefined : await t.bench.person(t.page(hidden), { windowId: window });
          const front = await t.bench.person(t.page(path), { windowId: window });
          const title = path === '/ash' ? '^Ash' : '^Birch';
          const id = await until('its window', () => display.xdotool('search', '--name', title));
          return { id, at: [left + 325, 400] as const, window, front, behind };
        };
        const ash = await opens('/ash', 0, '/hidden');
        const birch = await opens('/birch', 700);
        // An agent loads it again.
        t.bench.noLongerUntouched(birch.front);
        using app = await display.otherApp();
        await display.xdotool('windowmove', app.id, '20', '620');
        await display.xdotool('set_num_desktops', '2');
        using far = await display.otherApp();
        await display.xdotool('set_desktop_for_window', far.id, '1');

        const works = [
          t.run(`await page.goto(${js(t.page('/agents'))}); ${again(AGENTS.opens)}`),
          t.run(again(AGENTS.clicks), { tab: `here/chrome:${ash.behind}` }),
          t.run(`${ANSWERS} ${again(AGENTS.shows)}`, { tab: `here/chrome:${birch.front}` }),
        ];
        const person = new Person(t, display, [ash, birch, { id: app.id, at: [250, 750] }], far.id);
        const end = Date.now() + FOR_MS - 3_000;
        while (Date.now() < end) await person.goes();
        for (const done of await Promise.all(works)) t.has(done.rest, /done/, 'the agents went on meanwhile');
        t.is(person.did.length > 15, 'the person moved', person.did);
        const { missed, did } = person;
        t.is(missed <= did.length / 8, 'almost everything they do gets them where they want', { missed, did });
        const strays = t.told('key').filter(({ path }) => !/ash|birch|window/.test(path));
        t.is(strays.length === 0, 'no letter landed in a tab of an agent', strays);
      },
      { within: FOR_MS + PATIENCE_MS },
    ),
    check('as long as no agent works, nobody asks for a window', async (t) => {
      const { display } = t.bench;
      if (!display) return;
      await t.run(`await page.goto(${js(t.page('/ash'))})`);
      const agents = Number(await display.xdotool('search', '--name', `^Agents' window`));
      using left = await display.otherApp();
      using right = await display.otherApp();
      await display.xdotool('windowmove', left.id, '20', '620', 'windowmove', right.id, '700', '620');
      await display.xdotool('set_num_desktops', '2');
      const [requests, start] = [display.requests(), display.focus.length];
      const beside = [1380, 980] as const;
      const places = [[250, 750], [950, 750], [400, 300], beside, beside] as const;
      const moves = wanders(display, places, [left.id, right.id]);
      for (const end = Date.now() + ALONE_MS; Date.now() < end;) {
        const [asked, since] = [requests.length, display.focus.length - 1];
        const move = one(moves);
        // There can be no window for it.
        await move().catch(() => undefined);
        await sleep(SHORT_MS);
        // The window manager can choose the agents' window when the one in front goes. Then they get another one.
        const isGiven = display.focus.slice(since).some(({ window }) => window === agents);
        t.is(isGiven || requests.length === asked, 'nobody asks for a window', { move: String(move), requests });
      }
      t.is(display.focus.length - start > 15, 'the person moved', display.focus.slice(start));
    }),
  ],
});
