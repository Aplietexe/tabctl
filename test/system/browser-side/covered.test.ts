// The person's window is as large as the screen, as it mostly is, and nothing of the agents' window can be seen. Vivaldi
// draws nothing in such a window by itself.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import type { TabId } from '../../../src/shared/names.ts';
import { until } from '../../harness/outside.ts';
import { drawings, LIMIT, oneWorld, VIVALDI } from './start.ts';

const here = oneWorld();
let earlier: Page;
let persons: TabId;

/** Another window of the person's, with a tab behind the one in front. */
async function secondWindow(): Promise<TabId> {
  const url = JSON.stringify(here.site.url('form.html?page=behind'));
  const made = await here.inExtension(`(async () => {
    const window = await chrome.windows.create({ url: ${url}, left: 60, top: 60, width: 900, height: 700 });
    return (await chrome.tabs.create({ windowId: window.id, url: ${url}, active: false })).id;
  })()`);
  const id = Number(made);
  const loaded = `chrome.tabs.get(${id}).then(({ status, url }) => status === 'complete' && url !== '')`;
  await until('the tab has loaded', async () => (await here.inExtension(loaded)) === true);
  return id as TabId;
}

test('the window of the person covers all others', LIMIT, async () => {
  const first = Number(await here.inExtension(`chrome.windows.getAll().then(([{ id }]) => id)`));
  // Before an agent opens anything: no person goes to a window and back within half a second after that.
  persons = await secondWindow();
  await here.inExtension(`chrome.windows.update(${first}, { focused: true })`);
  earlier = await here.agent.open(here.site.url('form.html?page=earlier'));
  // A page has loaded before it is drawn. On a busy computer its window was covered by then, and nothing of it ever seen.
  await picture(earlier);
  await here.inExtension(`chrome.windows.update(${first}, { state: 'maximized' })`);
  const isLarge = `chrome.system.display.getInfo().then(async ([{ workArea }]) => {
    const { state, width, focused } = await chrome.windows.get(${first});
    return state === 'maximized' && width >= workArea.width && focused;
  })`;
  await until('the window is large and in front', async () => (await here.inExtension(isLarge)) === true);
});

/** The buttons look different under the mouse, so the page has to be drawn each time. */
async function click(page: Page): Promise<void> {
  for (let round = 0; round < 3; round++) {
    await page.locator('#count').click({ timeout: 5_000 });
    await page.locator('#save').hover({ timeout: 5_000 });
  }
  await page.mouse.wheel(0, 50);
  assert.equal(await page.locator('#count').textContent(), '3');
}
const picture = async (page: Page): Promise<void> => assert.ok((await page.screenshot()).length > 1_000);
/** Nothing of it was ever seen. The agent hears so soon, and not after half a minute that time ran out. */
const noPicture = (page: Page): Promise<void> =>
  assert.rejects(page.screenshot(), /gives no picture of this page\. .*other windows cover its window/);

/** On macOS such a page has one if it was drawn before the window was covered. */
const pictureOrNot = (page: Page): Promise<void> => picture(page).catch(() => noPicture(page));

test('a tab that is opened now takes click after click, and is drawn as always', LIMIT, async () => {
  const page = await here.agent.open(here.site.url('form.html?page=now'));
  await click(page);
  // Right after the clicks a slow computer can still be busy with them.
  let count = 0;
  await until('it is drawn as always', async () => (count = await drawings(page)) > 10).catch(() =>
    assert.fail(`${count} drawings in a second`),
  );
  await (!VIVALDI ? picture : process.platform === 'darwin' ? pictureOrNot : noPicture)(page);
  await page.close();
});

test('one that was open before, and its picture', LIMIT, async () => {
  await click(earlier);
  await picture(earlier);
});

test('a tab of the person behind another one in a window that is covered too', LIMIT, async () => {
  const page = await here.agent.browser.connect(persons, 'person');
  await click(page);
  await (VIVALDI ? noPicture : picture)(page);
});
