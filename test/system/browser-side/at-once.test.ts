// The person and agents do things in the same moment. The person clicks, types and switches apps without a pause, in any
// order, and agents open, click and ask. Wherever the person goes they stay, and their letters go there too.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from 'playwright-core';
import { openAnotherApp } from '../../harness/hands.ts';
import { until } from '../../harness/outside.ts';
import { SOON_MS } from '../../harness/patience.ts';
import { note } from '../../harness/record.ts';
import { type Act, stayOf } from '../../harness/whereabouts.ts';
import { cornerOfFront, seen } from './observed.ts';
import { oneWorld, SLOWER } from './start.ts';

const skip = process.platform === 'linux' && 'tabctl does not support Chrome on Linux.';
const here = skip ? undefined : oneWorld('observe.html?page=left');

const FOR_MS = 60_000;
/** A window that a page opens can be in front for so long (front.test.ts). */
const SHORT_MS = process.platform === 'win32' ? 1_500 : 500;
const LETTERS = 'abc';
const one = <T>(all: readonly T[]): T => all[Math.floor(Math.random() * all.length)]!;

test(
  'the person goes where they want and stays there, whatever agents do meanwhile',
  { timeout: 240_000 * SLOWER, skip },
  async (t) => {
    assert.ok(here);
    const { agent, site } = here;
    const { hands } = agent.test.display;
    const [width = 0, height = 0] = (await here.inExtension(
      'chrome.system.display.getInfo().then(([{ workArea }]) => [workArea.width, workArea.height])',
    )) as number[];
    const column = Math.floor(width / 3);
    const low = Math.floor(height * 0.6);

    // Three next to each other, and none of them over another.
    const browsers = await hands.front();
    const app = await openAnotherApp([column, 0, column, low]);
    try {
      await until('the other app is in front', async () => {
        const now = await hands.front();
        return now !== browsers && now !== '0' && !now.includes('behind') && !now.includes('google.Chrome');
      });
      const [left, top, wide, high] = await app.place();

      const clicks = async (x: number, y: number): Promise<void> => {
        await hands.move(x, y);
        await hands.click();
      };
      const puts = (window: string, from: number, to: number): Promise<unknown> =>
        here.inExtension(`${window}.then(({ id }) => chrome.windows.update(id, { state: 'normal', focused: true }).then(() =>
        chrome.windows.update(id, { left: ${from}, top: 0, width: ${to - from}, height: ${low} })))`);
      // On both sides of it, or both on the side with more room: a window of Chrome is at least 500 wide.
      const [before, after] = [left, width - left - wide];
      const more = before > after ? [0, before] : [left + wide, width];
      const middle = Math.floor((more[0]! + more[1]!) / 2);
      const beside = Math.min(before, after) >= 500;
      const sides = beside
        ? [
            [0, before],
            [left + wide, width],
          ]
        : [
            [more[0]!, middle],
            [middle, more[1]!],
          ];
      const right = `chrome.windows.create({ url: ${JSON.stringify(site.url('observe.html?page=right'))} })`;
      await puts(
        "chrome.windows.getAll({ windowTypes: ['normal'] }).then(([first]) => first)",
        sides[0]![0]!,
        sides[0]![1]!,
      );
      await puts(right, sides[1]![0]!, sides[1]![1]!);
      await until('the page on the right is there', () => seen(site, 'right').some(({ type }) => type === 'ready'));
      // With the first one Chrome shows its bar, and every page is lower from then on.
      const own = await agent.open(
        site.url(`works.html?page=own&place=left%3D20,top%3D${low + 20},width%3D300,height%3D200`),
      );
      // Of an app that is not in front macOS tells no page where the mouse is.
      await clicks(Math.floor((sides[0]![0]! + sides[0]![1]!) / 2), Math.floor(low / 2));
      const spots = [await cornerOfFront(here, 'left'), await cornerOfFront(here, 'right')];
      // Beside the field, and never twice in the same place: that can be a double click.
      let count = 0;
      const inPage = (at: number) => (): Promise<void> =>
        clicks(spots[at]!.x + 60 + 10 * (count++ % 15), spots[at]!.y + 55);
      const inApp = (): Promise<void> => clicks(left + Math.floor(wide / 2) + 10 * (count++ % 5), top + high - 40);
      const places = { left: inPage(0), app: inApp, right: inPage(1) };
      const windows: Record<string, string> = {};
      for (const [name, goes] of Object.entries(places)) {
        const before = Object.values(windows);
        await goes();
        windows[name] = await until(`they are in the ${name}`, async () => {
          const now = await hands.front();
          return now !== '0' && !now.includes('behind') && !before.includes(now) && now;
        });
        await sleep(300);
      }
      const all = Object.values(windows);
      assert.equal(new Set(all).size, 3, JSON.stringify(windows));

      const behind = await agent.browser.connect(await here.persons('form.html?page=behind'), 'person');
      const front = Number(
        await here.inExtension(
          `chrome.tabs.query({ active: true }).then((all) => all.find(({ url }) => url.includes('page=right')).id)`,
        ),
      );
      const inFront = await agent.browser.connect(front as never, 'person');
      const end = Date.now() + FOR_MS * SLOWER;
      const again = async (work: () => Promise<unknown>): Promise<void> => {
        while (Date.now() < end) {
          await work();
          await sleep(Math.random() * 300);
        }
      };
      const opens = async (): Promise<void> => {
        const id = one(['#window', '#tab', '#later']);
        const [opened] = await Promise.all([own.waitForEvent('popup') as Promise<Page>, own.click(id)]);
        await sleep(Math.random() * 300);
        if (id === '#window') await own.click('#again');
        await sleep(Math.random() * 300);
        await opened.close();
      };
      const asks = (): Promise<unknown> => inFront.evaluate("void setTimeout(() => confirm('x'), 50)");
      const agents = [
        again(opens),
        again(() => behind.click('#count')),
        again(async () => {
          await inFront.click('#button');
          if (Math.random() < 0.3) await asks();
        }),
      ];

      await app.isBusy();

      const following = await hands.follow();
      const acts: (Act & { readonly typedAt: number })[] = [];
      while (Date.now() < end) {
        const [name, goes] = one([
          ...Object.entries(places),
          ...Object.entries(places),
          ['switch', () => hands.switches()] as const,
        ]);
        const at = Date.now();
        await goes();
        await sleep(Math.random() * 1_200);
        const typedAt = Date.now();
        await hands.type(LETTERS);
        await sleep(Math.random() * 600);
        acts.push({ what: name, at, to: name === 'switch' ? all : [windows[name]!], until: Date.now(), typedAt });
      }
      await Promise.all(agents);
      const { fronts } = following;
      following.stop();
      const nameOf = (window: string): string =>
        Object.entries(windows).find(([, its]) => its === window)?.[0] ?? `another one, ${window}`;
      for (const { at, window } of fronts) note('front', nameOf(window), at);

      const stays = acts.map((act) => stayOf(fronts, act, { soon: SOON_MS, short: SHORT_MS }));
      const away = stays.flatMap((stay) => stay.away.map(({ ms }) => ms));
      const strays = site.said.filter(({ page, what }) => page === 'own' && what === 'key');
      t.diagnostic(
        JSON.stringify({
          acts: acts.length,
          wrong: stays.flatMap(({ what, wrong }) => (wrong ? [`${what}: ${wrong}`] : [])),
          slowest: Math.max(...stays.map(({ came }) => came)),
          away: away.toSorted((a, b) => b - a).slice(0, 20),
          timesAway: away.length,
          strays: strays.length,
        }),
      );
      assert.ok(acts.length > 20, 'the person did enough');
      assert.deepEqual(
        stays.flatMap(({ what, wrong }) => (wrong ? [`${what}: ${wrong}`] : [])),
        [],
      );
      // A key that is pressed while a window of an agent is in front goes there (SPEC.md, "What you may notice").
      const isAway = acts.some((act, i) =>
        stays[i]!.away.some(({ at, ms }) => at < act.until && at + ms > act.typedAt),
      );
      assert.ok(strays.length === 0 || isAway, `${strays.length} letters went to a page of an agent`);
    } finally {
      await app.close();
    }
  },
);
