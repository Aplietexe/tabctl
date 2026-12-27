// Until a browser has painted a page for the first time, it throws presses and keys away and reports that all went well.
// On a busy computer an agent can be faster than that. Here the painting is held back on purpose.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { forgetSize } from '../../../src/program/relay/inside.ts';
import { LIMIT, oneWorld } from './start.ts';

const here = oneWorld();
const HELD_MS = 1_500;
const options =
  process.platform === 'win32' ? { ...LIMIT, skip: 'On Windows a process cannot be stopped for a while.' } : LIMIT;

/** Loads something while the process that paints stands still, and acts there before it goes on. */
async function unpainted(load: () => Promise<unknown>, act: () => Promise<void>): Promise<void> {
  const browser = await here.agent.test.outside.browser();
  const { processInfo } = (await browser.send('SystemInfo.getProcessInfo')) as {
    processInfo: { type: string; id: number }[];
  };
  browser.close();
  const painter = processInfo.find(({ type }) => type === 'GPU');
  assert.ok(painter, 'no process of the browser paints');
  const goOn = (): boolean => process.kill(painter.id, 'SIGCONT');
  process.kill(painter.id, 'SIGSTOP');
  // Not only once the page has loaded: the browser itself can wait for that process.
  const later = setTimeout(goOn, HELD_MS);
  try {
    await load();
    await act();
  } finally {
    clearTimeout(later);
    goOn();
  }
}

/** A tab that has not shown anything yet. */
async function newTab(): Promise<Page> {
  const { browser } = here.agent;
  return browser.connect(await browser.create(), 'agents');
}

test('keys and clicks wait until the page is there', options, async () => {
  const name = here.name();
  const page = await newTab();
  const load = () => page.goto(here.site.url(`form.html?page=${name}`));
  await unpainted(load, async () => {
    await page.locator('#name').focus();
    await page.keyboard.type('Ada L');
    await page.locator('#gift').check();
    await page.locator('#save').click();
    assert.deepEqual((await here.site.wait(name, 'saved')).more, { name: 'Ada L', gift: true });
  });
  await page.close();
});

test('a page that shows nothing hears them too', options, async () => {
  const name = here.name();
  const page = await newTab();
  const load = () => page.goto(here.site.url(`empty.html?page=${name}`));
  await unpainted(load, async () => {
    await page.keyboard.press('a');
    await page.mouse.click(50, 50);
    assert.equal((await here.site.wait(name, 'keydown')).more, 'a');
    await here.site.wait(name, 'mousedown');
  });
  await page.close();
});

test('a click waits for the frame of another site that it goes to', options, async () => {
  const name = here.name();
  const page = await here.agent.open(here.site.url('still.html'));
  await page.locator('#save').click();
  const inner = JSON.stringify(here.site.url(`form.html?page=${name}`, 'other'));
  const frame = `document.body.prepend(Object.assign(document.createElement('iframe'), { src: ${inner} }))`;
  const load = async () => {
    await page.evaluate(frame);
    await here.site.wait(name, 'ready');
  };
  await unpainted(load, async () => {
    await page.frameLocator('iframe').locator('#gift').check();
  });
  await page.close();
});

test('the next script sees the original page size even before the browser can paint it', options, async () => {
  const page = await here.agent.open(here.site.url('still.html'));
  const size = (): Promise<unknown> => page.evaluate('[innerWidth, innerHeight]');
  const before = await size();
  await page.setViewportSize({ width: 390, height: 500 });
  assert.deepEqual(await size(), [390, 500]);
  await unpainted(
    () => forgetSize(page),
    async () => assert.deepEqual(await size(), before),
  );
  await page.close();
});
