// Pages that want to fill the screen. Nobody looks at them, and what the person looks at has to stay where it is.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from 'playwright-core';
import { until } from '../../harness/outside.ts';
import { SLOWER } from '../../harness/patience.ts';
import { LIMIT, VIVALDI, windowsWorld } from './start.ts';

const here = windowsWorld();
const secure = (path: string): string => here.site.url(path).replace('site.test', 'localhost');

/** With the address of the tab in front. */
const windows = async (): Promise<string> =>
  JSON.stringify(
    await here.inExtension(
      `chrome.windows.getAll({ populate: true }).then((all) => all.map(({ id, focused, state, tabs }) =>
        ({ id, focused, state, front: tabs.find(({ active }) => active)?.url })))`,
    ),
  );
/** Not before the person's window, the first one, is in front again: the check before this one can have taken that from it. */
async function asTheyAre(): Promise<string> {
  let now = '';
  await until("the person's window is in front", async () => /^[^}]*"focused":true/.test((now = await windows())));
  return now;
}
/** The page is told no `times`, and the windows are again as they were. */
async function refused(page: Page, does: () => Promise<unknown>, times = 1): Promise<void> {
  const before = await asTheyAre();
  await does();
  await here.fact(page, 'no full screen', times);
  assert.equal(await page.evaluate(() => document.fullscreenElement), null);
  await until('the windows are as before', async () => (await windows()) === before);
  await goesOn(page);
  assert.equal(here.factsOf(here.tabOf(page)).length, times, 'told once for each');
}
async function goesOn(page: Page): Promise<void> {
  const before = Number(await page.locator('#count').textContent());
  await page.locator('#count').click();
  assert.equal(await page.locator('#count').textContent(), String(before + 1));
}

test('a click asks for it: the browser refuses, and the agent is told', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(secure(`windows/full.html?page=${name}`));
  await refused(page, () => page.locator('#full').click());
  // the words of the browser itself
  const error = VIVALDI ? 'TypeError: Permissions check failed' : 'TypeError: not granted';
  const { more } = await here.site.wait(name, 'got');
  assert.deepEqual(more, { heard: ['fullscreenerror'], full: false, can: true, error });
  // An older name of the function. Vivaldi gives it and takes it back.
  await refused(page, () => page.locator('#old').click(), 2);
  await page.close();
});

test('a page that asks without a click is refused as by hand, and nobody is told', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(secure(`windows/full.html?page=${name}&atOnce`));
  const { more } = await here.site.wait(name, 'got');
  assert.equal((more as { full: boolean }).full, false);
  await goesOn(page);
  assert.deepEqual(here.factsOf(here.tabOf(page)), []);
  await page.close();
});

// Our stops are in none of them. Vivaldi gives them the screen, and they lose it at once.
for (const framed of [false, true])
  test(`${framed ? 'a frame of another site' : 'a page without https'}: nothing is covered`, LIMIT, async () => {
    const path = `windows/full.html?page=${here.name()}`;
    const page = await here.agent.open(framed ? secure('windows/full.html?page=around') : here.site.url(path));
    if (framed)
      await page.evaluate(
        (src) => {
          const frame = Object.assign(document.createElement('iframe'), { src, allow: 'fullscreen' });
          return new Promise((loaded) => {
            frame.onload = loaded;
            document.body.append(frame);
          });
        },
        here.site.url(path).replace('site.test', '127.0.0.1'),
      );
    await refused(page, () => (framed ? page.frameLocator('iframe') : page).locator('#full').click());
    await page.close();
  });

async function inFront(path: string): Promise<Page> {
  const page = await here.agent.open(here.site.url(path));
  await here.inExtension(`chrome.tabs.update(${here.tabOf(page)}, { active: true }).then(() => 0)`);
  // Whoever goes to a tab themselves does not press anything in it sooner.
  await sleep(500 * SLOWER);
  return page;
}

// Slow: the extension takes long to ask the browser which window is the agents'.
for (const slow of [false, true])
  test(
    `a tab in front of the agents’ window: the person’s window is in front again${slow ? ', on a slow computer' : ''}`,
    LIMIT,
    async () => {
      const page = await inFront(`windows/full.html?page=${here.name()}`);
      // Else Chrome does what the next check is about.
      const tab = here.tabOf(page)!;
      const params = { enabled: false };
      await here.agent.browser.call('cdp', { tab, method: 'Emulation.setFocusEmulationEnabled', params });
      if (slow)
        await here.inExtension(`(() => {
        globalThis.query = chrome.tabs.query;
        chrome.tabs.query = async (...given) => {
          await new Promise((done) => setTimeout(done, 300));
          return query.apply(chrome.tabs, given);
        };
      })()`);
      try {
        await refused(page, () => page.locator('#full').click());
      } finally {
        if (slow) await here.inExtension('void (chrome.tabs.query = query)');
      }
      await page.close();
    },
  );

const FILLS = { ...LIMIT, skip: VIVALDI && 'Vivaldi always refuses, as the check before this one shows.' };
test('there Chrome fills only the tab, or refuses, and nothing else changes', FILLS, async () => {
  const name = here.name();
  const page = await inFront(`windows/full.html?page=${name}`);
  const before = await asTheyAre();
  await page.locator('#full').click();
  const { more } = await here.site.wait(name, 'got');
  const { full } = more as { full: boolean };
  await until('the windows are as before', async () => (await windows()) === before);
  await goesOn(page);
  assert.equal(await page.evaluate(() => document.fullscreenElement !== null), full);
  if (!full) await here.fact(page, 'no full screen');
  assert.equal(here.factsOf(here.tabOf(page)).length, full ? 0 : 1);
  await page.close();
});

for (const size of ['normal', 'maximized']) {
  const isLost = size === 'maximized' && VIVALDI && process.platform === 'darwin';
  const skip = isLost && 'There Vivaldi gives a maximized window another size after that, also by hand.';
  test(`a tab of the person, behind in a ${size} window`, { ...LIMIT, skip }, async () => {
    const resize = (state: string): Promise<unknown> =>
      here.inExtension(
        `chrome.windows.getAll().then(([theirs]) => chrome.windows.update(theirs.id, { state: '${state}' })).then(() => 0)`,
      );
    await resize(size);
    const name = here.name();
    const tab = await here.persons(`windows/full.html?page=${name}`);
    const page = await here.agent.browser.connect(tab, 'person');
    await refused(page, () => page.locator('#full').click());
    await here.inExtension(`chrome.tabs.remove(${tab}).then(() => 0)`);
    await resize('normal');
  });
}
