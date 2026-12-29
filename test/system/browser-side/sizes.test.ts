// What a page of the agents' takes for its window, which is not in front of it (extension/sizes.ts). Needs no mouse.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { forgetSize } from '../../../src/program/relay/inside.ts';
import { until } from '../../harness/outside.ts';
import { seen } from './observed.ts';
import { LIMIT, oneWorld } from './start.ts';

const here = oneWorld();
const MAC = process.platform === 'darwin';

type Pair = readonly [number, number];
const less = (a: Pair, b: Pair): Pair => [a[0] - b[0], a[1] - b[1]];

/** Of the agents' window, and of what is in front there. */
async function real(): Promise<{ window: Pair; page: Pair; ours: boolean; focused: boolean }> {
  const its = `chrome.tabs.query({ url: chrome.runtime.getURL('agents.html') }).then(async ([ours]) => {
    const { width, height, focused, tabs } = await chrome.windows.get(ours.windowId, { populate: true });
    const front = tabs.find(({ active }) => active);
    return { window: [width, height], page: [front.width, front.height], ours: front.id === ours.id, focused };
  })`;
  return (await here.inExtension(its)) as Awaited<ReturnType<typeof real>>;
}

/** `opened`: by a page, so that it was in front of that window for a moment. */
async function fits(page: Page, name: string, opened?: 'opened'): Promise<void> {
  await page.locator('#button').click();
  const click = await until(`${name} has heard the click`, () =>
    seen(here.site, name).findLast(({ type }) => type === 'click'),
  );
  const [inner, outer, at, screen] = (await page.evaluate(
    `[[innerWidth, innerHeight], [outerWidth, outerHeight], [screenX, screenY], [screen.width, screen.height]]`,
  )) as [Pair, Pair, Pair, Pair];
  const { window, page: size } = await real();
  const all = JSON.stringify({ inner, outer, at, screen, click: click['fromScreen'], window, size });
  console.log(name, all);

  // Chrome's "… started debugging this browser" comes there only after the first page.
  const [[side, bars], [sideThere, barsThere]] = [less(outer, inner), less(window, size)];
  assert.equal(side, sideThere, all);
  assert.ok(bars > 0 && bars <= barsThere && bars >= barsThere - 60, `the frame around it, ${all}`);
  const [x, y] = click['fromScreen'] as [number, number];
  assert.ok(x >= 0 && y >= 0 && x < screen[0] && y < screen[1], `the page is on the screen, ${all}`);
  const below = less([x, y], at);
  if (MAC) {
    assert.deepEqual(outer, window, all);
    if (opened) assert.ok(below[0] >= 0 && below[1] >= 0, `the page is in its window, ${all}`);
    else assert.deepEqual(below, [side, bars], `the page is right below the toolbars, ${all}`);
  }
  if (!opened) {
    const resized = seen(here.site, name).filter(({ type }) => type === 'resize');
    assert.deepEqual(resized, []);
  }
}

test('the window fits the page, on every page of the tab and in many tabs at once', LIMIT, async () => {
  const names = [here.name(), here.name(), here.name()];
  const pages = await Promise.all(names.map((name) => here.agent.open(here.site.url(`observe.html?page=${name}`))));
  for (const [at, page] of pages.entries()) {
    await fits(page, names[at]!);
    await page.frameLocator('#frame').locator('#button').click();
    await until('the frame has heard the click', () =>
      seen(here.site, `${names[at]}-frame`).some(({ type, on }) => type === 'click' && on === 'button'),
    );
  }
  const { ours, focused } = await real();
  assert.deepEqual([ours, focused], [true, false], 'our page is in front there, and the window is behind');
  const [page] = pages;
  for (const site of ['other', undefined] as const) {
    const name = here.name();
    await page!.goto(here.site.url(`observe.html?page=${name}`, site));
    await fits(page!, name);
  }
  await Promise.all(pages.map((each) => each.close()));
});

test('a picture is as large as the page, and a size that a script chose is gone after it', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(here.site.url(`observe.html?page=${name}`));
  const size = (): Promise<[Pair, Pair]> => page.evaluate('[[innerWidth, innerHeight], [outerWidth, outerHeight]]');
  const [before, outer] = await size();
  assert.ok([...before, ...outer].every((n) => n > 0));
  const picture = await page.screenshot({ scale: 'css' });
  assert.deepEqual([picture.readUInt32BE(16), picture.readUInt32BE(20)], before);
  await page.setViewportSize({ width: 390, height: 500 });
  // Something else comes to the front there meanwhile.
  await (await here.agent.open(here.site.url('still.html'))).close();
  assert.deepEqual((await size())[0], [390, 500]);
  await forgetSize(page);
  // Chrome's debugging bar can appear after the first measurement. Use the current frame of the window.
  const { window, page: front } = await real();
  const [inner, restored] = await size();
  assert.deepEqual(restored, outer);
  assert.deepEqual(less(outer, inner), less(window, front));
  await page.close();
});

test('the person goes to the tab and away again', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(here.site.url(`observe.html?page=${name}`));
  const go = (tab: string): Promise<unknown> =>
    here.inExtension(`chrome.tabs.query({}).then((all) => chrome.tabs.update(all.find(({ url }) => ${tab}).id, { active: true }))
      .then(({ windowId }) => chrome.windows.get(windowId)).then(({ left, top, width, height }) => [left, top, width, height])`);
  const sees = '[screenX, screenY, outerWidth, outerHeight]';
  const there = JSON.stringify(await go(`url.endsWith('page=${name}')`));
  await until('the page is in front there', async () => JSON.stringify(await page.evaluate(sees)) === there);
  await go(`url === chrome.runtime.getURL('agents.html')`);
  // On Windows Chrome gives a page behind the same place as in front.
  if (process.platform !== 'win32')
    await until('it is behind', async () => JSON.stringify(await page.evaluate(sees)) !== there);
  await fits(page, name, 'opened');
  await page.close();
});

test('it fits a window that the page opened', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(here.site.url(`observe.html?page=${here.name()}`));
  const url = JSON.stringify(here.site.url(`observe.html?page=${name}`));
  await page.evaluate(`addEventListener('click', () => window.open(${url}), { once: true })`);
  const [opened] = await Promise.all([page.waitForEvent('popup'), page.locator('#button').click()]);
  await until('it is there', () => seen(here.site, name).length > 0);
  await fits(opened, name, 'opened');
  const next = here.name();
  await opened.goto(here.site.url(`observe.html?page=${next}`, 'other'));
  await fits(opened, next, 'opened');
  await page.close();
  await opened.close();
});
