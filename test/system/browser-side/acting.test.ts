// Playwright through the extension, in tabs that nobody looks at. The page's server judges.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { until } from '../../harness/outside.ts';
import { drawings, LIMIT, oneWorld } from './start.ts';

const here = oneWorld();

test('what an agent does in a page reaches its server', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(here.site.url(`form.html?page=${name}`));
  await page.getByLabel('Name').fill('Ada');
  await page.getByLabel('Name').press('End');
  await page.keyboard.type(' L');
  await page.getByLabel('Gift wrap').check();
  await page.locator('#save').click();
  assert.deepEqual((await here.site.wait(name, 'saved')).more, { name: 'Ada L', gift: true });
  await page.close();
});

test('five tabs typed in at the same time keep their texts apart', LIMIT, async () => {
  const texts = ['first tab', 'second one', 'and a third', 'number four', 'the last, five'];
  await Promise.all(
    texts.map(async (text) => {
      const name = here.name();
      const page = await here.agent.open(here.site.url(`form.html?page=${name}`));
      await page.locator('#name').focus();
      await page.keyboard.type(text, { delay: 5 });
      await page.locator('#save').click();
      assert.deepEqual((await here.site.wait(name, 'saved')).more, { name: text, gift: false });
      await page.close();
    }),
  );
});

test('tabs clicked in turns hear every click, and soon', { timeout: 40_000 }, async (test) => {
  const { agent, site } = here;
  const names = Array.from({ length: 5 }, () => here.name());
  const pages = await Promise.all(names.map((name) => agent.open(site.url(`still.html?page=${name}`))));
  const since = agent.log.length;
  const times: number[] = [];
  const click = async (page: Page): Promise<void> => {
    const from = performance.now();
    await page.locator('#save').click({ timeout: 5_000 });
    times.push(Math.round(performance.now() - from));
  };
  for (let round = 0; round < 6; round++) for (const page of pages) await click(page);
  for (let round = 0; round < 2; round++) await Promise.all(pages.map(click));
  for (const name of names) await until(`${name} has heard all`, () => site.of(name, 'clicked').length === 8);
  const pictures = agent.log
    .slice(since)
    .filter(({ to, method }) => to === 'extension' && method === 'Page.captureScreenshot');
  test.diagnostic(`ms: ${times.join(' ')}; made to draw again: ${pictures.length}`);
  assert.ok(Math.max(...times) < 3_000, times.join(' '));
  for (const page of pages) await page.close();
});

test('a page that nobody looks at draws on after it was used', LIMIT, async () => {
  const page = await here.agent.open(here.site.url('still.html'));
  // Up to its first input every page draws by itself.
  for (let round = 0; round < 3; round++) await page.locator('#save').click({ timeout: 5_000 });
  await page.mouse.wheel(0, 200);
  assert.ok((await page.screenshot({ timeout: 5_000 })).length > 1_000);
  const count = await drawings(page);
  assert.ok(count > 10, `${count} drawings in a second`);
  await page.close();
});

test('a page of its own in a tab, without listening to the console', LIMIT, async () => {
  const page = await here.agent.open(here.site.url('form.html'));
  await page.setContent(`<h1>Mine</h1><img src="${here.site.url('none.png')}">`);
  assert.equal(await page.locator('h1').textContent(), 'Mine');
  await page.close();
});

test('an address the browser refuses to extensions is explained', LIMIT, async () => {
  const page = await here.agent.open(here.site.url('form.html'));
  await assert.rejects(page.goto('data:text/html,x'), /Use page\.setContent/);
  await page.close();
});

test('only the tabs of the person are left, and none was brought to the front', LIMIT, async () => {
  const tabs = await here.agent.browser.call('tabs', {});
  assert.deepEqual(
    tabs.map(({ url, active, agents }) => ({ url, active, agents })),
    [{ url: here.site.url('form.html?page=person'), active: true, agents: false }],
  );
});

test(
  'a page is busy when a key is meant for it, and other tabs are typed into meanwhile: each gets its own',
  LIMIT,
  async () => {
    const [busy, ...others] = await Promise.all(
      [1, 2, 3].map(async () => {
        const page = await here.agent.open(here.site.url(`form.html?page=${here.name()}`));
        await page.locator('#name').focus();
        return page;
      }),
    );
    assert.ok(busy);
    // Longer than the others wait for it.
    const work = busy.evaluate(() => {
      for (const end = Date.now() + 3_000; Date.now() < end;);
    });
    const typed = busy.keyboard.type('mine');
    await Promise.all(others.map((page) => page.keyboard.type('of another', { delay: 60 })));
    await Promise.all([work, typed]);
    assert.equal(await busy.locator('#name').inputValue(), 'mine');
    for (const page of others) assert.equal(await page.locator('#name').inputValue(), 'of another');
    await Promise.all([busy, ...others].map((page) => page.close()));
  },
);

test(
  'the mouse passes over one tab while another has the keyboard: the keys of each go to its own',
  LIMIT,
  async () => {
    const [one, other] = [
      await here.agent.open(here.site.url('form.html')),
      await here.agent.open(here.site.url('form.html')),
    ];
    for (const page of [one, other]) await page.locator('#name').focus();
    await one.keyboard.type('one');
    await other.mouse.move(40, 40);
    await other.keyboard.type('other');
    await one.mouse.move(40, 40);
    await one.keyboard.type(' again');
    assert.deepEqual(
      [await one.locator('#name').inputValue(), await other.locator('#name').inputValue()],
      ['one again', 'other'],
    );
    for (const page of [one, other]) await page.close();
  },
);

test(
  'a key has to wait for a frame that is stuck, and another tab is typed into meanwhile: each gets its own',
  LIMIT,
  async () => {
    const [name, address] = [here.name(), (page: string) => here.site.url(`form.html?page=${page}`)];
    const [first, other] = [await here.agent.open(address(name)), await here.agent.open(address(here.name()))];
    await other.locator('#name').focus();
    // From outside, as if the page did it. For an agent that does it the wait would be over before the first key.
    // The first frame may still say who it is before it computes. The second one runs with it and cannot. On a busy computer
    // both can, and then there are two more.
    const page = await here.agent.test.outside.session(({ url }) => url === address(name));
    await page.run(`
      document.getElementById('name').focus();
      const stuck = () => document.body.append(
        Object.assign(document.createElement('iframe'), { src: '${here.site.url('stuck.html', 'other')}' }),
      );
      const two = () => {
        addEventListener('message', stuck, { once: true });
        stuck();
      };
      two();
      setTimeout(two, 9_000);`);
    page.close();
    let [mine, others, waited] = [0, 0, false];
    const typing = (async () => {
      // Until one had to: on a busy Windows it can take seconds before the frame computes at all.
      for (; !waited; mine++) {
        const began = Date.now();
        // One command. Of a key that waited, its release would give this tab the keyboard again.
        await first.keyboard.insertText('m');
        waited = Date.now() - began >= 1_000;
      }
    })();
    for (; !waited; others++) await other.keyboard.press('o', { delay: 20 });
    await typing;
    assert.deepEqual(
      [await first.locator('#name').inputValue(), await other.locator('#name').inputValue()],
      ['m'.repeat(mine), 'o'.repeat(others)],
    );
    for (const tab of [first, other]) await tab.close();
  },
);
