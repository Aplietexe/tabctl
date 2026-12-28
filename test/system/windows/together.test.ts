// Many tabs that load at the same moment. The browser puts pages and frames of one site into one process, and when the
// debugger holds one of them, all stand still.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../harness/outside.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { SLOWER, windowsWorld } from './start.ts';

const here = windowsWorld();
const address = (count: number): string =>
  here.site.url('windows/around.html').replace('site.test', count % 2 ? 'one.localhost' : 'two.localhost');

/** Behind, in the person's window. No script uses it. */
const persons = async (windowId: number, url: string): Promise<TabId> =>
  Number(
    await here.inExtension(
      `chrome.tabs.create({ windowId: ${windowId}, active: false, url: '${url}' }).then(({ id }) => id)`,
    ),
  ) as TabId;
const statusOf = (tab: TabId): Promise<unknown> =>
  here.inExtension(`chrome.tabs.get(${tab}).then(({ status, url }) => url ? status : 'nothing')`);

test('every page finishes loading, also those of the person', { timeout: 300_000 * SLOWER }, async () => {
  const person = (await here.agent.browser.call('tabs', {})).find(({ active, agents }) => active && !agents);
  assert.ok(person);
  const agents = await Promise.all(Array.from({ length: 6 }, () => here.agent.open('about:blank')));
  for (let round = 0; round < 12; round++) {
    const loading = agents.map((page, count) => page.goto(address(count + round)));
    const tabs = await Promise.all([0, 1, 2].map((count) => persons(person.windowId, address(count))));
    const ends = await Promise.allSettled(loading);
    assert.deepEqual(
      ends.flatMap((end) => (end.status === 'rejected' ? [String(end.reason)] : [])),
      [],
      `round ${round}`,
    );
    for (const tab of tabs)
      await until(`round ${round}: the person's tab has loaded`, async () => (await statusOf(tab)) === 'complete');
    await here.inExtension(`chrome.tabs.remove(${JSON.stringify(tabs)}).then(() => 0)`);
  }
});
