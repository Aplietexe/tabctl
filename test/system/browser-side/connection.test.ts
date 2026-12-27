// The connection between Playwright and a tab, when things happen in an unlucky order.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Locator, Page } from 'playwright-core';
import { ChannelEnded, TabGone } from '../../../src/program/channel.ts';
import { takeOver } from '../../harness/agent.ts';
import { until } from '../../harness/outside.ts';
import { LIMIT, oneWorld, SOON_MS } from './start.ts';

const here = oneWorld();

test('a tab that closes while it is being connected', LIMIT, async () => {
  const { browser, test: machine } = here.agent;
  const tab = await here.persons(`form.html?page=${here.name()}`);
  const attach = await machine.host.when({ to: 'program', op: 'attach' }, { does: 'hold' });
  const connecting = browser.connect(tab, 'person');
  connecting.catch(() => {});
  await attach.caught;
  await here.inExtension(`chrome.tabs.remove(${tab})`);
  await assert.rejects(connecting, TabGone);
  attach.release();
  await assert.rejects(browser.connect(tab, 'person'));
});

test('all who connect to a tab at once get the same page', LIMIT, async () => {
  const { browser } = here.agent;
  const tab = await here.persons(`form.html?page=${here.name()}`);
  const pages = await Promise.all([1, 2, 3, 4].map(() => browser.connect(tab, 'person')));
  assert.equal(new Set(pages).size, 1);
  assert.equal(await browser.connect(tab, 'person'), pages[0]);
  await browser.close(tab);
});

test('a page that stands still is given up, and connected when it goes on', LIMIT, async () => {
  const { browser, test: machine } = here.agent;
  const name = here.name();
  const tab = await here.persons(`form.html?page=${name}`);
  const attach = await machine.host.when({ to: 'program', op: 'attach' }, { does: 'hold' });
  const connecting = browser.connect(tab, 'person');
  await attach.caught;
  const letting = browser.letGo(tab);
  await assert.rejects(connecting, /let go/);
  assert.equal(browser.pageOf(tab), undefined);
  // The next one does not wait for the one before.
  const page = browser.connect(tab, 'person');
  attach.release();
  await letting;
  await (await page).locator('#save').click();
  await here.site.wait(name, 'saved');
  await browser.close(tab);
});

test('connecting a tab that was let go waits until it is connected', LIMIT, async () => {
  const { browser, events } = here.agent;
  const tab = await here.persons(`form.html?page=${here.name()}`);
  const page = await browser.connect(tab, 'person');
  const attached = `chrome.debugger.getTargets().then((all) => all.some(({ tabId, attached }) => tabId === ${tab} && attached))`;
  await browser.letGo(tab);
  const url = here.site.url('form.html?page=elsewhere');
  await here.inExtension(`chrome.tabs.update(${tab}, { url: ${JSON.stringify(url)} }).then(() => 0)`);
  await until('the tab is elsewhere', async () =>
    String(await here.inExtension(`chrome.tabs.get(${tab}).then(({ url }) => url)`)).endsWith('elsewhere'),
  );
  assert.equal(await browser.connect(tab, 'person'), page);
  assert.equal(await here.inExtension(attached), true);
  assert.equal(page.url(), url);
  const went = events.filter((event) => event.on === 'went' && event.tab === tab);
  assert.equal(went.length, 2);
  await browser.close(tab);
});

test('the browser ends the connection, and says so', LIMIT, async () => {
  const { browser, events } = here.agent;
  const page = await here.agent.open(here.site.url('form.html'));
  const tab = browser.tabOf(page)!;
  const cuts = (): number => events.filter((event) => event.on === 'cut' && event.tab === tab).length;
  await page.locator('#name').fill('n');
  assert.equal(cuts(), 0);
  // Another extension's frame, as a password manager shows it. The browser cuts whoever is connected.
  await page.evaluate("location.search = '?frame'");
  await page.locator('#password').fill('p');
  await until('the browser has cut it', () => cuts() > 0);
  await page.locator('#count').click();
  assert.equal(await page.locator('#count').textContent(), '1');
  await page.close();
});

test(
  'a function that a script gave its page works on when the browser has ended the connection, and once for each call',
  LIMIT,
  async () => {
    const { browser, events } = here.agent;
    const page = await here.agent.open(here.site.url('form.html'));
    const tab = browser.tabOf(page)!;
    const heard: string[] = [];
    await page.exposeFunction('ask', (text: string) => {
      heard.push(text);
      return `heard ${text}`;
    });
    await page.evaluate("location.search = '?frame'");
    await page.locator('#password').fill('p');
    await until('the browser has cut it', () => events.some((event) => event.on === 'cut' && event.tab === tab));
    assert.equal(await page.evaluate("ask('in the same page')"), 'heard in the same page');
    await page.goto(here.site.url('form.html'));
    assert.equal(await page.evaluate("ask('in the next')"), 'heard in the next');
    assert.deepEqual(heard, ['in the same page', 'in the next']);
    await page.close();
  },
);

test('let go and used again, with everything about its frames changed meanwhile', LIMIT, async () => {
  const { browser } = here.agent;
  const tab = await here.persons('frames.html');
  const page = await browser.connect(tab, 'person');
  const texts = (): Promise<string[]> =>
    Promise.all(
      page
        .frames()
        .slice(1)
        .map(async (frame) => String(await frame.evaluate('document.title'))),
    );
  assert.deepEqual((await texts()).sort(), ['goes', 'goes apart', 'moves', 'stays', 'stays apart']);
  const stays = page.frames().filter((frame) => frame.name().startsWith('stays'));

  await browser.letGo(tab);
  // from outside of tabctl, as the page would do it by itself
  await here.inExtension(
    `chrome.scripting.executeScript({ target: { tabId: ${tab} }, func: () => document.getElementById('change').click() })
      .then(() => 0)`,
  );
  const changed = `chrome.webNavigation.getAllFrames({ tabId: ${tab} }).then((all) => all.map(({ url }) => url).join())`;
  await until('the frames have changed', async () => {
    const urls = String(await here.inExtension(changed));
    return !/title=goes/.test(urls) && /title=moved/.test(urls) && /title=new/.test(urls);
  });

  assert.equal(await page.title(), 'Changed');
  assert.deepEqual((await texts()).sort(), ['moved', 'new', 'new apart', 'stays', 'stays apart']);
  // A frame that a script holds on to is the same one afterwards, also when it runs in a process of its own.
  assert.deepEqual(
    await Promise.all(stays.map((frame) => frame.locator('h1').textContent())),
    stays.map((f) => f.name()),
  );
  assert.ok(stays.every((frame) => !frame.isDetached()));
  await browser.close(tab);
});

test('a tab that was let go stays so until somebody uses it', LIMIT, async () => {
  const { browser, log } = here.agent;
  const tab = await here.persons(`frames.html`);
  const page = await browser.connect(tab, 'person');
  assert.equal(await page.title(), 'Frames');
  await browser.letGo(tab);
  const since = log.length;
  const attached = `chrome.debugger.getTargets().then((all) => all.some(({ tabId, attached }) => tabId === ${tab} && attached))`;
  // Five looks, one after the other, take longer than any answer that would still be on its way.
  for (let look = 0; look < 5; look++) assert.equal(await here.inExtension(attached), false);
  assert.deepEqual(
    log.slice(since).filter((passed) => passed.to === 'extension' && passed.tab === tab),
    [],
  );
  assert.equal(await page.title(), 'Frames');
  await browser.close(tab);
});

for (const how of ['frame', 'frame&late'])
  test(`another extension's frame in a page (${how}), and one that appears later`, LIMIT, async () => {
    const name = here.name();
    const page = await here.agent.open(here.site.url(`form.html?page=${name}&${how}`));
    await page.locator('#count').click();
    // The other extension puts its frame into the page now, and the browser cuts the connection because of it.
    await page.locator('#password').fill('p');
    await page.locator('#count').click();
    assert.equal(await page.locator('#count').textContent(), '2');
    await page.locator('#save').click();
    assert.deepEqual((await here.site.wait(name, 'saved')).more, { name: '', gift: false });
    await page.close();
  });

test('another extension fills its frame again after it was emptied', LIMIT, async () => {
  const page = await here.agent.open(here.site.url('form.html?frame&again'));
  for (const end = Date.now() + 1_500; Date.now() < end;) {
    const began = Date.now();
    await page.locator('#count').click();
    // A command that nobody helps is given up after a second, and a click needs several.
    assert.ok(Date.now() - began < SOON_MS, `a click took ${Date.now() - began} ms`);
  }
  await page.close();
});

test(
  'another extension fills its frame for a second: each click arrives once, and our script is there',
  // Up to 16 s in Chrome on a Linux VM: nearly every click waits until the frame is empty again.
  LIMIT,
  async () => {
    for (let round = 0; round < 3; round++) {
      const page = await here.agent.open(here.site.url('form.html?frame&often'));
      for (let count = 1; count <= 8; count++) {
        await page.locator('#count').click();
        assert.equal(await page.locator('#count').textContent(), String(count));
      }
      const since = here.agent.events.length;
      await page.evaluate("dispatchEvent(new Event('beforeprint'))");
      await until('our script tells that the page prints', () =>
        here.agent.events.slice(since).some((event) => event.on === 'said' && event.what === 'prints'),
      );
      await page.close();
    }
  },
);

test('something that runs for 20 s in the page', LIMIT, async () => {
  const page = await here.agent.open(here.site.url('form.html'));
  const from = Date.now();
  assert.equal(await page.evaluate(() => new Promise((done) => setTimeout(() => done('at last'), 20_000))), 'at last');
  assert.ok(Date.now() - from >= 19_000);
  await page.close();
});

test('one script is called off and the page goes on', LIMIT, async () => {
  const { browser } = here.agent;
  const page = await here.agent.open(here.site.url('form.html'));
  const stop = new AbortController();
  const waits = browser.until(stop.signal, () => page.locator('#not-there').click({ timeout: 0 }));
  const other = page.waitForFunction('window.done === 1');
  waits.catch(() => {});
  await page.locator('#count').click();
  stop.abort(Error('the agent stopped it'));
  await assert.rejects(waits);
  await page.evaluate('window.done = 1');
  await other;
  await page.locator('#count').click();
  assert.equal(await page.locator('#count').textContent(), '2');
  await page.close();
});

test('the part of the extension that starts programs has ended, and comes back by itself', LIMIT, async () => {
  const before = here.agent;
  await before.test.endWorker();
  await assert.rejects(before.browser.call('tabs', {}), ChannelEnded);
  here.agent = await takeOver(before.test);
  assert.ok((await here.agent.browser.call('tabs', {})).length > 0);
});

test('the program is killed and started again', LIMIT, async () => {
  const before = here.agent;
  const name = here.name();
  const page = await before.open(here.site.url(`form.html?page=${name}`));
  await page.locator('#name').fill('still here');
  const tab = before.browser.tabOf(page)!;
  const works = page.waitForFunction('window.never');
  // The clock that looks every 30 s would hide it if the browser did not start the next one at once.
  await here.inExtension('chrome.alarms.clearAll()');
  process.kill(before.test.host.pid, 'SIGKILL');
  await assert.rejects(works);
  await assert.rejects(before.browser.call('tabs', {}), ChannelEnded);

  here.agent = await takeOver(before.test);
  assert.ok((await here.agent.browser.call('tabs', {})).some(({ id }) => id === tab));
  const again = await here.agent.browser.connect(tab, 'agents');
  await again.locator('#save').click();
  assert.deepEqual((await here.site.wait(name, 'saved')).more, { name: 'still here', gift: false });
  await again.close();
});

test('the extension is loaded again while tabs are open', LIMIT, async () => {
  const before = here.agent;
  await until('developer mode', () => before.test.developerMode(), 60_000);
  const name = here.name();
  const page = await before.open(here.site.url(`form.html?page=${name}`));
  await page.locator('#name').fill('still here');
  const tab = before.browser.tabOf(page)!;
  await before.browser.call('reload', {});
  here.agent = await takeOver(before.test);
  const { browser } = here.agent;
  const again = await browser.connect(tab, 'agents');
  await again.locator('#save').click();
  assert.deepEqual((await here.site.wait(name, 'saved')).more, { name: 'still here', gift: false });
  await again.close();
  // The browser closed our page with the extension. The window is still known as the agents'.
  const other = await here.agent.open(here.site.url('form.html'));
  const tabs = await browser.call('tabs', {});
  assert.equal(tabs.find(({ id }) => id === browser.tabOf(other))?.agents, true);
  const ours = "chrome.tabs.query({ url: chrome.runtime.getURL('agents.html') }).then((all) => all.length)";
  assert.equal(await here.inExtension(ours), 1);
  await other.close();
});

/** What the page got, and a password field that brings the frame of another extension with the first event of this kind. */
const lure = async (page: Page, on: string): Promise<void> => {
  await page.evaluate((on) => {
    const password = Object.assign(document.createElement('input'), { type: 'password' });
    const bring = (): void => {
      document.body.append(password);
      password.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      // The frame is there, and the connection gone, before the page has done with the event.
      for (const end = Date.now() + 300; Date.now() < end;);
    };
    const got: string[] = [];
    for (const type of ['mousedown', 'mouseup', 'click', 'keydown', 'keyup', 'input'])
      document.addEventListener(
        type,
        (event) => {
          got.push(event instanceof KeyboardEvent ? `${type} ${event.key}` : type);
          document.title = got.join();
          if (type === on && !password.isConnected) bring();
        },
        { capture: true },
      );
  }, on);
};
const CLICK = 'mousedown,mouseup,click';
for (const [what, on, act, got] of [
  ['a click', 'mousedown', (at) => at.click(), CLICK],
  ['a click', 'mouseup', (at) => at.click(), CLICK],
  ['a click', 'click', (at) => at.click(), CLICK],
  ['a double click', 'click', (at) => at.dblclick(), `${CLICK},${CLICK}`],
  ['a key', 'keydown', (at) => at.press('a'), 'keydown a,input,keyup a'],
  ['text', 'input', (at) => at.pressSequentially('ab'), 'keydown a,input,keyup a,keydown b,input,keyup b'],
] as const satisfies [string, string, (at: Locator) => Promise<void>, string][])
  test(`${what}, and at ${on} the page brings a frame of another extension: the page gets it once`, LIMIT, async () => {
    const page = await here.agent.open(here.site.url('form.html'));
    const tab = here.agent.browser.tabOf(page)!;
    await lure(page, on);
    await act(page.locator(got.startsWith('mouse') ? '#count' : '#name'));
    const cuts = (): boolean => here.agent.events.some((event) => event.on === 'cut' && event.tab === tab);
    await until('the browser has cut it', cuts);
    // A second try of Playwright's comes at once.
    await new Promise((done) => setTimeout(done, 500));
    assert.equal(await page.title(), got);
    await page.close();
  });
