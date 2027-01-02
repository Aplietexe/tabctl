// The person uses their windows and another app while agents work, and goes wherever they like by clicking there. What
// agents open covers none of it, and takes the person nowhere. The system says which window is in front.
import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from 'playwright-core';
import type { TabId } from '../../../src/shared/names.ts';
import { openAnotherApp } from '../../harness/hands.ts';
import { until } from '../../harness/outside.ts';
import { SOON_MS } from '../../harness/patience.ts';
import { note } from '../../harness/record.ts';
import { type Act, stayOf } from '../../harness/whereabouts.ts';
import { seen } from './observed.ts';
import { oneWorld, SLOWER } from './start.ts';

const skip = process.platform === 'linux' && 'tabctl does not support Chrome on Linux.';
const here = skip ? undefined : oneWorld('observe.html?page=left');

const FOR_MS = 60_000;
/**
 * A window that a page opens can be in front for so long (front.test.ts). On a Mac Chrome stands still for some 550 ms each
 * tenth time that an agent closes one, and that window stays until then. macOS can also take so long to bring an app over the
 * browser again.
 */
const SHORT_MS = process.platform === 'win32' ? 1_500 : 700;
/** What comes in front goes again within that on a Mac. So does what was there as the person clicked. */
const ARRIVES_MS = 500;
const LETTERS = 'abc';
/**
 * Agents wait for so long at most between two things they do. The Macs of GitHub have three processors, and without a pause
 * nothing is left of them for the browser and the person. Then this measures the computer.
 */
const PAUSE_MS = process.platform === 'darwin' ? 2_000 : 300;
/** In a round of about 55. On Windows it happens about twice in 1,000 times (https://github.com/Aplietexe/tabctl/issues/1). */
const WRONG_AT_MOST = process.platform === 'win32' ? 1 : 0;
const one = <T>(all: readonly T[]): T => all[Math.floor(Math.random() * all.length)]!;

/** How busy all processors were since then, in %. */
function processors(): () => number {
  const count = (): { idle: number; all: number } => {
    const times = cpus().flatMap((one) => Object.entries(one.times));
    const sum = (of: typeof times): number => of.reduce((total, [, ms]) => total + ms, 0);
    return { idle: sum(times.filter(([kind]) => kind === 'idle')), all: sum(times) };
  };
  const before = count();
  return () => {
    const now = count();
    return Math.round(100 * (1 - (now.idle - before.idle) / (now.all - before.all)));
  };
}

type Place = 'left' | 'app' | 'right';
interface Desk {
  /** Clicks there. */
  readonly goes: Readonly<Record<Place, () => Promise<void>>>;
  /** What the system calls each. */
  readonly windows: Readonly<Record<Place, string>>;
  /** The address of a page for an agent. It puts small windows where they are over nothing. */
  readonly works: string;
  readonly nameOf: (window: string) => string;
  readonly close: () => Promise<void>;
}

/** Two windows of Chrome and another app, next to each other. The person has been in each, and is in the one on the right. */
async function desk(): Promise<Desk> {
  assert.ok(here);
  const { agent, site } = here;
  const { hands } = agent.test.display;
  const [width = 0, height = 0] = (await here.inExtension(
    'chrome.system.display.getInfo().then(([{ workArea }]) => [workArea.width, workArea.height])',
  )) as number[];
  const low = Math.floor(height * 0.6);
  const browsers = await hands.front();
  const app = await openAnotherApp([Math.floor(width / 3), 0, Math.floor(width / 3), low]);
  const apps = await until('the other app is in front', async () => {
    const now = await hands.front();
    return now !== browsers && now !== '0' && !now.includes('behind') && !now.includes('google.Chrome') && now;
  });
  const [from, top, wide, high] = await app.place();

  // On both sides of it, or both on the side with more room: a window of Chrome is at least 500 wide.
  const [before, after] = [
    [0, from],
    [from + wide, width],
  ] as const;
  const more = from > width - from - wide ? before : after;
  const middle = Math.floor((more[0] + more[1]) / 2);
  const isRoomy = Math.min(from, width - from - wide) >= 500;
  const [left, right] = isRoomy
    ? [before, after]
    : [
        [more[0], middle],
        [middle, more[1]],
      ];
  const puts = (window: string, [start = 0, end = 0]: readonly number[]): Promise<unknown> =>
    here.inExtension(`${window}.then(({ id }) =>
      chrome.windows.update(id, { state: 'normal', left: ${start}, top: 0, width: ${end - start}, height: ${low} }))`);
  await puts("chrome.windows.getAll({ windowTypes: ['normal'] }).then(([first]) => first)", left);
  await puts(`chrome.windows.create({ url: ${JSON.stringify(site.url('observe.html?page=right'))} })`, right);
  await until('the page on the right is there', () => seen(site, 'right').some(({ type }) => type === 'ready'));
  // The system brings a new window to the front a little later too.
  await sleep(1_000);

  // Never twice in the same place: that can be a double click.
  let count = 0;
  const clicks = (x: number, y: number) => async (): Promise<void> => {
    await hands.move(x + 10 * (count++ % 5), y);
    await hands.click();
  };
  const goes = {
    left: clicks(left[0]! + 280, low - 60),
    app: clicks(from + Math.floor(wide / 2), top + high - 40),
    right: clicks(right[0]! + 280, low - 60),
  };
  const windows = { left: '', app: apps, right: '' };
  for (const place of ['left', 'app', 'right'] as const) {
    const known = Object.values(windows);
    await goes[place]();
    // The system takes its time to go there.
    await sleep(500);
    windows[place] = await until(`they are in the ${place}`, async () => {
      const now = await hands.front();
      return now !== '0' && !now.includes('behind') && (place === 'app' ? now === apps : !known.includes(now)) && now;
    });
    // On a Mac the first click only brings it there. The keys would go to the address bar, and its list is a window too.
    await goes[place]();
    await sleep(500);
  }
  await app.isBusy();
  return {
    goes,
    windows,
    works: site.url(`works.html?page=own&place=left%3D20,top%3D${low + 20},width%3D300,height%3D200`),
    nameOf: (window) => Object.entries(windows).find(([, its]) => its === window)?.[0] ?? `another one, ${window}`,
    close: async () => {
      await app.close();
      const isLeft = `tabs.some(({ url }) => url.includes('page=left'))`;
      await here.inExtension(`chrome.windows.getAll({ populate: true }).then((all) =>
        Promise.all(all.filter(({ tabs }) => !${isLeft}).map(({ id }) => chrome.windows.remove(id)))).then(() => 0)`);
    },
  };
}

const opens = async (page: Page, id: string): Promise<Page> =>
  (await Promise.all([page.waitForEvent('popup') as Promise<Page>, page.click(id)]))[0];

test('what agents open covers no window of the person', { timeout: 240_000 * SLOWER, skip }, async () => {
  assert.ok(here);
  const { agent } = here;
  const { hands } = agent.test.display;
  const { goes, windows, works, nameOf, close } = await desk();
  const covered: string[] = [];
  const visits = async (after: string): Promise<void> => {
    for (const place of ['left', 'app', 'right'] as const) {
      await sleep(1_000);
      await goes[place]();
      const isThere = async (): Promise<boolean> => (await hands.front()) === windows[place];
      for (const end = Date.now() + 2_000; Date.now() < end && !(await isThere());) await sleep(50);
      if (!(await isThere())) covered.push(`${after}, a click on the ${place} goes to ${nameOf(await hands.front())}`);
    }
  };
  try {
    await visits('before any agent came');
    const page = await agent.open(works);
    await visits('after an agent opened its first tab');
    for (const [id, what] of [
      ['#tab', 'a tab'],
      ['#window', 'a window'],
    ] as const) {
      const opened = await opens(page, id);
      await visits(`after its page opened ${what}`);
      await opened.close();
    }
    assert.deepEqual(covered, []);
    await page.close();
  } finally {
    await close();
  }
});

test(
  'the person goes where they want and stays there, whatever agents do in the same moment',
  { timeout: 240_000 * SLOWER, skip },
  async () => {
    assert.ok(here);
    const { agent, site } = here;
    const { hands } = agent.test.display;
    const { goes, windows, works, nameOf, close } = await desk();
    try {
      const own = await agent.open(works);
      const behind = await agent.browser.connect(await here.persons('form.html?page=behind'), 'person');
      const find = `chrome.tabs.query({ active: true }).then((all) => all.find(({ url }) => url.includes('page=right')).id)`;
      const inFront = await agent.browser.connect(Number(await here.inExtension(find)) as TabId, 'person');
      const end = Date.now() + FOR_MS * SLOWER;
      const again = async (work: () => Promise<unknown>): Promise<void> => {
        while (Date.now() < end) {
          await work();
          await sleep(Math.random() * PAUSE_MS);
        }
      };
      const agents = [
        again(async () => {
          const id = one(['#window', '#tab', '#later']);
          const opened = await opens(own, id);
          await sleep(Math.random() * 300);
          if (id === '#window') await own.click('#again');
          await sleep(Math.random() * 300);
          await opened.close();
        }),
        again(() => behind.click('#count')),
        again(async () => {
          await inFront.click('#button');
          if (Math.random() < 0.3) await inFront.evaluate("void setTimeout(() => confirm('x'), 50)");
        }),
      ];

      const spent = processors();

      const following = await hands.follow();
      const acts: (Act & { readonly typedAt: number })[] = [];
      const places = ['left', 'app', 'right'] as const;
      while (Date.now() < end) {
        const what = one([...places, ...places, 'switch'] as const);
        const at = Date.now();
        await (what === 'switch' ? hands.switches() : goes[what]());
        await sleep(Math.random() * 1_200);
        const typedAt = Date.now();
        await hands.type(LETTERS);
        await sleep(Math.random() * 600);
        const to = what === 'switch' ? Object.values(windows) : [windows[what]];
        acts.push({ what, at, to, until: Date.now(), typedAt });
      }
      await Promise.all(agents);
      const { fronts } = following;
      following.stop();
      for (const { at, window } of fronts) note('front', nameOf(window), at);

      const stays = acts.map((act) => stayOf(fronts, act, { soon: SOON_MS, short: SHORT_MS, arrives: ARRIVES_MS }));
      const wrong = stays.flatMap(({ what, wrong: why }) => (why ? [`${what}: ${why}`] : []));
      const away = stays.flatMap((stay) => stay.away.map(({ ms }) => ms)).toSorted((a, b) => b - a);
      const hurried = stays.filter(({ home, wrong: why }) => home === undefined && !why).length;
      const strays = site.said.filter(({ page, what }) => page === 'own' && what === 'key').length;
      const slowest = Math.max(...stays.map(({ came }) => came));
      const middle = away[Math.floor(away.length / 2)];
      console.log(
        `at once: ${acts.length} acts, ${wrong.length} wrong, ${hurried} too short to tell, the slowest took ${slowest} ms, ${away.length} times away for up to ${away[0]} ms and mostly ${middle} ms, ${strays} letters went astray, the computer was ${spent()} % busy`,
      );
      for (const one of wrong) console.log(`at once: wrong: ${one}`);
      assert.ok(acts.length > 20, 'the person did enough');
      assert.ok(wrong.length <= WRONG_AT_MOST, `${wrong.length} wrong: ${wrong.join(', ')}`);
      // A key that is pressed while a window of an agent is in front goes there (SPEC.md, "What you may notice").
      const isAway = acts.some((act, i) =>
        stays[i]!.away.some(({ at, ms }) => at < act.until && at + ms > act.typedAt),
      );
      assert.ok(strays === 0 || isAway, `${strays} letters went to a page of an agent`);
    } finally {
      await close();
    }
  },
);
