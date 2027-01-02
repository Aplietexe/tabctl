// The person is in another app while agents work. The system itself says who is in front.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TabId } from '../../../src/shared/names.ts';
import { openAnotherApp } from '../../harness/hands.ts';
import { until } from '../../harness/outside.ts';
import { LIMIT, oneWorld } from './start.ts';

const skip = process.platform === 'linux' && 'No desktop of Linux tells every program which app is in front.';
const here = skip ? undefined : oneWorld('observe.html?page=hand');

/**
 * So long the browser may be over the app of the person each time. A Windows inside a VM is several times slower. The Macs of
 * GitHub differ: the same code took no more than 461 ms on one, and 805 ms on another.
 */
const SHORT_MS = process.platform === 'win32' ? 1_500 : 1_000;

/** On macOS it comes after the app. The calculator can show one window and then another as it starts. */
const withoutNumber = (front: string): string => front.replace(/ \d+$/, '');

test(
  'the app of the person stays in front when agents open tabs and pages open more',
  { ...LIMIT, skip },
  async (t) => {
    assert.ok(here);
    const { agent, site } = here;
    const { hands } = agent.test.display;
    const browsers = await hands.front();
    const app = await openAnotherApp();
    try {
      const persons = await until('the other app is in front', async () => {
        const now = await hands.front();
        return now !== browsers && !now.includes('behind') && withoutNumber(now);
      });
      const does: Readonly<Record<string, () => Promise<void>>> = {
        'the first tab, with a window': async () => {
          await agent.open(site.url('still.html'));
        },
        'six tabs at once': async () => {
          await Promise.all(Array.from({ length: 6 }, () => agent.open(site.url('still.html'))));
        },
        'a tab that a page opens': async () => {
          const page = await agent.open(site.url('still.html'));
          const name = here.name();
          const url = JSON.stringify(site.url(`still.html?page=${name}`));
          await page.evaluate(`void window.open(${url})`);
          await until('it is there', () => site.requests.some(({ path }) => path.includes(name)));
        },
        'a window that a page opens': async () => {
          const page = await agent.open(site.url('still.html'));
          const name = here.name();
          const url = JSON.stringify(site.url(`still.html?page=${name}`));
          await page.evaluate(`void window.open(${url}, '', 'width=500,height=400')`);
          await until('it is there', () => site.requests.some(({ path }) => path.includes(name)));
        },
        'a window that a page opens while the person selects something in their app': async () => {
          const page = await agent.open(site.url('still.html'));
          const [left, top, width, height] = await app.place();
          await hands.move(left + width / 2, top + height / 2);
          await hands.hold(async () => {
            const name = here.name();
            const url = JSON.stringify(site.url(`still.html?page=${name}`));
            await page.evaluate(`void window.open(${url}, '', 'width=500,height=400')`);
            await until('it is there', () => site.requests.some(({ path }) => path.includes(name)));
            await new Promise((later) => setTimeout(later, 500));
          });
        },
        'clicks and keys in the tab of the person that is in front of its window': async () => {
          const its = `chrome.tabs.query({ active: true }).then((all) => all.find(({ url }) => url.includes('page=hand')).id)`;
          const tab = Number(await here.inExtension(its)) as TabId;
          const page = await agent.browser.connect(tab, 'person');
          for (const text of ['some ', 'more']) {
            await page.locator('#text').click();
            await page.keyboard.type(text);
          }
          assert.equal(await page.locator('#text').inputValue(), 'some more');
        },
      };
      const wrong: string[] = [];
      for (const [what, act] of Object.entries(does)) {
        let end = 0;
        const seen = await hands.appsInFront(async () => {
          const start = performance.now();
          await act();
          // It can come late: over a while in which nothing else happens.
          await new Promise((later) => setTimeout(later, 1_500));
          end = performance.now() - start;
        });
        const over = seen.flatMap(({ app: now, at }, index) =>
          (process.platform === 'darwin' ? now !== persons : /chrome/i.test(now))
            ? [Math.round((seen[index + 1]?.at ?? end) - at)]
            : [],
        );
        t.diagnostic(`${what}: the app lost the front for ${over.join(' and ') || 0} ms`);
        if (over.some((ms) => ms > SHORT_MS)) wrong.push(`${what}: ${over.join(' and ')} ms`);
        const now = withoutNumber(await hands.front());
        if (now !== persons) wrong.push(`${what}: in front is ${now} and not ${persons}`);
      }
      assert.deepEqual(wrong, []);
    } finally {
      await app.close();
    }
  },
);
