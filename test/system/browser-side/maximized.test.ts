// The person's window fills the screen, as most of the time, when an agent opens its first tab.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../harness/outside.ts';
import { LIMIT, oneWorld } from './start.ts';

const here = oneWorld();

test('behind a window that fills the screen, each tab gives a picture', LIMIT, async (t) => {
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
  for (const page of [first, second, first]) assert.ok((await page.screenshot({ timeout: 15_000 })).length > 1_000);
});
