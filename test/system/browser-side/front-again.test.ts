// The person comes back to the browser from another app, while the front is still kept from the browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { openAnotherApp } from '../../harness/hands.ts';
import { until } from '../../harness/outside.ts';
import { cornerOfFront, seen } from './observed.ts';
import { oneWorld, SLOWER } from './start.ts';

const skip = process.platform === 'linux' && 'No desktop of Linux tells every program which app is in front.';
const here = skip ? undefined : oneWorld('observe.html?page=hand');

/** The browser comes to the front by itself for some ms, and goes back. */
const MOMENTS = {
  'after it went back': 'other',
  'while it is there': 'browser',
} as const;

/** On macOS the number of the window comes after the app, and it is another one while the app is only on its way. */
const appOf = (front: string): string => front.split(/[ ,]/, 1)[0] ?? '';

/** So long the person can be out of the browser again: the system gives the front back only some time after it was told. */
const OUT_MS = process.platform === 'darwin' ? 500 : 100;

/** Often enough: where Windows is in all this when the person clicks is not the same twice. */
const TIMES = 4;

for (const [moment, inFront] of Object.entries(MOMENTS))
  test(
    `who goes to the browser right after an agent opened a tab stays there: ${moment}`,
    { timeout: 180_000 * SLOWER, skip },
    async () => {
      assert.ok(here);
      const { agent, site } = here;
      const { hands } = agent.test.display;
      const page = await agent.open(site.url('still.html'));
      for (let time = 0; time < TIMES; time++) {
        const { x, y } = await cornerOfFront(here, 'hand');
        const browsers = await hands.front();
        const app = await openAnotherApp();
        try {
          const other = await until('the other app is in front', async () => {
            const now = await hands.front();
            // between two windows there is none for a moment
            return now !== browsers && now !== '0' && !now.includes('behind') && now;
          });
          // Where the other app does not cover the page: beside it, or below.
          const [left, top, width, height] = await app.place();
          const isBeside = x + 15 < left || x + 15 >= left + width;
          await hands.move(x + 15, isBeside || y + 15 < top ? y + 15 : top + height + 15);
          const name = here.name();
          // Far away from the mouse: on Windows it can stay over the person's window of Vivaldi when they are in another app.
          const place = "'width=300,height=200,left=' + (screen.availWidth - 320)";
          await page.evaluate(`void window.open(${JSON.stringify(site.url(`still.html?page=${name}`))}, '', ${place})`);
          // Not each window brings the browser along.
          for (const end = Date.now() + 1_000; inFront === 'browser' && Date.now() < end;)
            if ((await hands.front()) !== other) break;
          // Later each time: tabctl can be just giving the front back.
          if (inFront === 'browser') await sleep(time * 15);
          if (inFront === 'other') {
            await until('the window is there', () => site.requests.some(({ path }) => path.includes(name)));
            await until('the other app has the front again', async () => {
              const now = await hands.front();
              return process.platform === 'darwin'
                ? appOf(now) === appOf(other) && !now.includes('behind')
                : now === other;
            });
          }
          const from = seen(site, 'hand').length;
          await hands.click();
          // On macOS a click on an app that is not in front only brings it there. The page never hears of it.
          await until('the click has arrived', async () =>
            process.platform === 'darwin'
              ? appOf(await hands.front()) === appOf(browsers)
              : seen(site, 'hand')
                  .slice(from)
                  .some(({ type }) => type === 'click'),
          );
          // For 3 s after an agent opened something the front is taken from the browser.
          let inBrowser = Date.now();
          for (const end = Date.now() + 3_500; Date.now() < end;) {
            const isOut = appOf(await hands.front()) === appOf(other);
            if (!isOut) inBrowser = Date.now();
            assert.ok(!isOut || Date.now() - inBrowser < OUT_MS, `the person was taken out, time ${time + 1}`);
          }
        } finally {
          await app.close();
        }
      }
    },
  );
