// Links that open an app: the browser never asks, the agent gets the whole address, and the page goes on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { until } from '../../harness/outside.ts';
import { LIMIT, windowsWorld } from './start.ts';

const here = windowsWorld();
const APP = 'zoommtg://zoom.example/join?confno=12345&pwd=x%20y&at=12:30&from=https://zoom.example/';
const MAIL = 'mailto:someone@example.com?subject=Hello%20there&body=One%3A%20two at 12:30';

const go = (page: Page, way: string): Promise<void> => page.locator(`#go-${way.replaceAll(' ', '-')}`).click();

/** The browser throws the debugger off when it asks, so a tab that kept it was not asked in. */
const wasCut = (page: Page, since: number): boolean =>
  here.agent.events.slice(since).some((event) => event.on === 'cut' && event.tab === here.tabOf(page));

/** The page is there again, not another one in its place, and answers. */
async function goesOn(page: Page, since: number): Promise<void> {
  await page.waitForURL(/apps\.html/);
  await page.locator('#count').click();
  assert.equal(await page.locator('#count').textContent(), '1');
  assert.ok(!wasCut(page, since), 'the browser threw the debugger off');
}

/** What the page can notice. No script world but the page's own hears this event, so it cannot be kept from it. The same
 * goes for the report below. */
const STOPPED = ['navigateerror'];

// `heard` is left out where the tab leaves the page for a moment.
for (const { way, address = APP, heard } of [
  { way: 'link', heard: STOPPED },
  { way: 'mail', address: MAIL.replaceAll(' ', '%20'), heard: STOPPED },
  { way: 'place', heard: STOPPED },
  { way: 'late', heard: STOPPED },
  { way: 'blank', heard: [] },
  { way: 'window', heard: [] },
  { way: 'frame', heard: ['report csp-violation'] },
  { way: 'server' },
  { way: 'server mail', address: MAIL.replaceAll(' ', '%20') },
  { way: 'server new tab', heard: [] },
  { way: 'server frame', heard: [] },
  { way: 'form' },
])
  test(`app by way of: ${way}`, LIMIT, async () => {
    const name = here.name();
    const since = here.agent.events.length;
    const page = await here.agent.open(here.site.url(`windows/apps.html?page=${name}`));
    const before = here.agent.browser.context.pages().length;
    await go(page, way);
    const [app] = await here.fact(page, 'app');
    assert.equal(app!.address, address);
    await goesOn(page, since);
    if (heard) {
      assert.equal(here.site.of(name, 'ready').length, 1, 'how often it was loaded');
      const all = () => here.site.of(name, 'heard').map(({ more }) => more);
      await until('the page has heard it', () => all().length >= heard.length);
      assert.deepEqual(all(), heard);
    }
    assert.equal(here.agent.browser.context.pages().length, before, 'no tab is left behind');
    await page.close();
  });

test('the next navigation wins even when the browser is slow to go back', LIMIT, async (t) => {
  const original = here.site.url(`windows/apps.html?page=${here.name()}`);
  const page = await here.agent.open(original);
  const history = await here.agent.test.host.when(
    { to: 'program', method: 'Page.getNavigationHistory', tab: here.tabOf(page) },
    { does: 'delay', ms: 1_100, times: 1 },
  );
  t.after(() => history.release());
  await go(page, 'form');
  await history.caught;
  const back = page.waitForEvent('framenavigated', (frame) => frame === page.mainFrame() && frame.url() === original);
  const next = here.site.url('form.html?page=another').replace('site.test', 'localhost');
  await Promise.all([back, page.goto(next)]);
  assert.equal(page.url(), next);
  await page.close();
});

test('the pages of the person, in tabs that no agent uses, get none of our rules', LIMIT, async () => {
  const name = here.name();
  const tab = await here.persons(`windows/apps.html?page=${name}`);
  await here.site.wait(name, 'ready');
  const page = await here.agent.open(here.site.url(`windows/apps.html?page=${name}-used`));
  // The rules count for what is loaded from now on.
  await page.reload();
  await here.inExtension(`chrome.tabs.reload(${tab})`);
  await until('it was loaded again', () => here.site.of(name, 'ready').length === 2);
  // Our rules take it for an app's, and by itself the browser drops it without asking anybody.
  const frame = `void document.body.append(Object.assign(document.createElement('iframe'), { src: 'vbscript:x' }))`;
  const persons = await here.agent.test.outside.session(({ url }) => url.endsWith(`page=${name}`));
  await persons.run(frame);
  persons.close();
  await page.evaluate(frame);
  await here.site.wait(`${name}-used`, 'heard');
  await new Promise((done) => setTimeout(done, 500));
  assert.deepEqual(here.site.of(name, 'heard'), []);
  await page.close();
  await here.inExtension(`chrome.tabs.remove(${tab})`);
});

for (const way of ['link', 'window', 'server', 'server new tab'])
  test(`app in a tab of the person, by way of: ${way}`, LIMIT, async () => {
    const tab = await here.persons(`windows/apps.html?page=${here.name()}`);
    const { browser } = here.agent;
    const since = here.agent.events.length;
    const page = await browser.connect(tab, 'person');
    await go(page, way);
    const [app] = await here.fact(page, 'app');
    assert.equal(app!.address, APP);
    await goesOn(page, since);
    await browser.close(tab);
  });
