// The person's window fills the screen, as most of the time, when an agent opens its first tab.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { until } from '../../harness/outside.ts';
import { LIMIT, oneWorld, VIVALDI } from './start.ts';

const here = oneWorld();
/**
 * Vivaldi says no after 3 s, three times. But now and then the first page is seen once, before its window is covered.
 * Such a page gets 12 s for its picture (relay/drawn.ts).
 */
const LONG = { timeout: 2 * LIMIT.timeout };

test('behind a window that fills the screen, a picture comes or says why not', LONG, async (t) => {
  await here.inExtension(
    `chrome.windows.getAll().then(([{ id }]) => chrome.windows.update(id, { state: 'maximized', focused: true }))`,
  );
  const first = await here.agent.open(here.site.url('still.html'));
  const windows = `chrome.windows.getAll().then((all) => all.map(({ focused, state, left, top, width, height }) =>
    [focused ? 'in front' : 'behind', state, left, top, width, height].join(' ')).join(', '))`;
  await until("the person's window is in front", async () =>
    /in front maximized.*behind/.test(String(await here.inExtension(windows))),
  );
  t.diagnostic(String(await here.inExtension(windows)));
  const second = await here.agent.open(here.site.url('still.html'));
  const picture = async (page: Page): Promise<number> => (await page.screenshot({ timeout: 15_000 })).length;
  for (const page of [first, second, first]) {
    const got = await picture(page).catch(String);
    // Vivaldi draws nothing in a window once it knows that it is covered completely.
    if (VIVALDI && typeof got === 'string') assert.match(got, /gives no picture of this page/);
    else assert.ok(Number(got) > 1_000, String(got));
  }
});
