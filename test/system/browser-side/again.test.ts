// The browser is closed and started again with the tabs from before.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { takeOver } from '../../harness/agent.ts';
import { until } from '../../harness/outside.ts';
import { LIMIT, oneWorld } from './start.ts';

const here = oneWorld();

for (const how of ['closed', 'killed'] as const)
  test(`tabs that agents want the moment the browser is back (${how})`, { timeout: 2 * LIMIT.timeout }, async () => {
    const { test: machine } = here.agent;
    const page = await here.agent.open(here.site.url(`form.html?page=${here.name()}`));
    await page.locator('#count').click();
    await machine.quit(how);
    await machine.launch(true);
    here.agent = await takeOver(machine);
    const { browser } = here.agent;
    await Promise.all(
      [1, 2, 3, 4].map(async () => {
        const name = here.name();
        const again = await here.agent.open(here.site.url(`form.html?page=${name}`));
        await again.locator('#name').fill(name);
        await again.locator('#save').click();
        assert.deepEqual((await here.site.wait(name, 'saved')).more, { name, gift: false });
      }),
    );
    // All in one window, apart from the person's.
    const windows = await until('the tabs from before are back', async () => {
      const tabs = await browser.call('tabs', {});
      const [own, others] = [true, false].map((agents) => tabs.filter((tab) => tab.agents === agents));
      return others!.length > 0 && { agents: new Set(own!.map((tab) => tab.windowId)), count: own!.length };
    });
    assert.equal(windows.agents.size, 1);
    assert.ok(windows.count >= 4);
  });
