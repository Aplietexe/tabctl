// An agent follows a link that opens a new tab. Nothing comes to the front, not even for a moment, and the page and the
// server of the site see what they see of a person.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from 'playwright-core';
import type { TabId } from '../../../src/shared/names.ts';
import { openAnotherApp } from '../../harness/hands.ts';
import { until } from '../../harness/outside.ts';
import { cornerOfFront } from './observed.ts';
import { LIMIT, oneWorld } from './start.ts';

const here = oneWorld('observe.html?page=person');
const isLinux = process.platform === 'linux';

/** What is in the page for each way to follow a link. MARK is the name of the page that it leads to. */
const LINKS: Readonly<Record<string, string>> = {
  'a link': '<a id="link" target="_blank" href="still.html?page=MARK"><b>Go</b></a>',
  'a link without a referrer': '<a id="link" target="_blank" rel="noreferrer" href="still.html?page=MARK">Go</a>',
  'a link that the page listens to':
    '<div id="stops"><a id="link" target="_blank" href="still.html?page=MARK">Go</a></div>',
  'a link in a part of its own': '<div id="host"></div>',
  'a script that wants nothing of the tab':
    "<button id=\"link\" onclick=\"window.got = window.open('still.html?page=MARK', '_blank', 'noopener')\">Go</button>",
  'a script that says nothing of itself either':
    "<button id=\"link\" onclick=\"window.got = window.open(new window.URL('still.html?page=MARK', location), '', ' noreferrer, noopener=1')\">Go</button>",
  'a link in a frame': '<iframe id="frame" src="still.html" width="300" height="100"></iframe>',
};
const BUILD = `(what, html) => {
  document.body.innerHTML = html;
  window.saw = [];
  addEventListener('click', ({ isTrusted, metaKey, ctrlKey, target }) => saw.push([isTrusted, metaKey || ctrlKey, target.localName].join()));
  document.getElementById('stops')?.addEventListener('click', (event) => event.stopPropagation());
  const host = document.getElementById('host');
  if (host) host.attachShadow({ mode: 'open' }).innerHTML = '<a id="link" target="_blank" href="still.html?page=' + what + '">Go</a>';
}`;

async function page(name: string, html: string): Promise<Page> {
  // As on most of the web: nobody can listen in on it.
  const own = await here.agent.open(here.site.url('still.html').replace('site.test', 'localhost'));
  await own.evaluate(`(${BUILD})('${name}', ${JSON.stringify(html.replaceAll('MARK', name))})`);
  return own;
}
/** Since then the browser said that a window has the focus. */
async function focused(since: number): Promise<string[]> {
  const saw = (await here.inExtension('globalThis.testSaw')) as readonly [number, string][];
  return saw.filter(([at, what]) => at >= since && /the focus is in window \d/.test(what)).map(([, what]) => what);
}
const linkIn = (own: Page, what: string) =>
  what.endsWith('frame') ? own.frameLocator('#frame').locator('#link') : own.locator('#link');

for (const [what, html] of Object.entries(LINKS))
  for (const how of ['clicks', 'presses Enter'])
    test(`${what}: an agent ${how}, and nothing comes to the front`, LIMIT, async () => {
      const name = here.name();
      const own = await page(name, html);
      if (what.endsWith('frame')) {
        const frame = await until('the frame has its page', () =>
          own.frames().find((one) => one !== own.mainFrame() && one.url().endsWith('still.html')),
        );
        await frame.waitForLoadState();
        await frame.locator('body').evaluate((body, mark) => {
          body.innerHTML = `<a id="link" target="_blank" href="still.html?page=${mark}">Go</a>`;
        }, name);
      }
      const link = linkIn(own, what);
      if (how !== 'clicks') await link.focus();
      await sleep(300);
      const since = Date.now();
      const [opened] = await Promise.all([
        // Playwright tells of no `popup` that knows nothing of its page.
        own.context().waitForEvent('page'),
        how === 'clicks' ? link.click() : own.keyboard.press('Enter'),
      ]);
      await opened.waitForLoadState();
      assert.match(opened.url(), new RegExp(`page=${name}$`));
      assert.deepEqual(await opened.evaluate(() => [opener, history.length, document.referrer !== '']), [
        null,
        1,
        !/referrer|says nothing/.test(what),
      ]);
      await sleep(500);
      assert.deepEqual(await focused(since), []);
      if (!/frame|listens/.test(what))
        assert.match(
          String(await own.evaluate('saw.join()')),
          /^true,false,(a|b|div|button)$/,
          'the page sees one plain click',
        );
      if (what.startsWith('a script')) assert.equal(await own.evaluate('got'), null, 'as Chrome answers it');
      await opened.close();
      await own.close();
    });

test('what the page does not let happen does not, and what needs the page stays with it', LIMIT, async () => {
  const name = here.name();
  const own = await page(
    name,
    `<a id="no" target="_blank" href="still.html?page=MARK">No</a>
     <a id="opener" target="_blank" rel="opener" href="still.html?page=MARK-opener">Opener</a>
     <a id="named" target="its-name" href="still.html?page=MARK-named">Named</a>`,
  );
  await own.evaluate(`document.getElementById('no').addEventListener('click', (event) => event.preventDefault())`);
  await own.click('#no');
  await own.evaluate(`for (const [id, more] of [['script', ''], ['small', 'noopener,width=300,height=200']]) {
    const button = document.createElement('button');
    button.id = id;
    button.textContent = id;
    button.onclick = () => (window.got = window.open('still.html?page=${name}-' + id, '', more));
    document.body.append(button);
  }`);
  const [small] = await Promise.all([own.context().waitForEvent('page'), own.click('#small')]);
  await small.close();
  const [asked] = await Promise.all([own.waitForEvent('popup'), own.click('#script')]);
  assert.equal(await own.evaluate('got !== null && !got.closed'), true, 'a script that can use the tab has it');
  await asked.close();
  for (const id of ['opener', 'named']) {
    const [opened] = await Promise.all([own.waitForEvent('popup'), own.click(`#${id}`)]);
    await opened.waitForLoadState();
    assert.equal(await opened.evaluate('opener !== null'), true, id);
    await opened.close();
  }
  assert.ok(!here.site.requests.some(({ path }) => path.endsWith(`page=${name}`)), 'the page said no');
  await own.close();
});

test('a page still opens nothing without a click', LIMIT, async () => {
  const name = here.name();
  const own = await page(name, LINKS['a link']!);
  const [opened] = await Promise.all([own.waitForEvent('popup'), own.click('#link')]);
  await opened.close();
  await until('the moment is over', async () => {
    const asked = `chrome.contentSettings.popups.get({ primaryUrl: ${JSON.stringify(own.url())} })`;
    return (await here.inExtension(`${asked}.then(({ setting }) => setting)`)) !== 'allow';
  });
  await own.close();
});

test(
  'the person follows a link beside an agent and is in the new tab, and the site hears the same of both',
  LIMIT,
  async () => {
    const { agent, site } = here;
    const { hands } = agent.test.display;
    const { x, y } = await cornerOfFront(here, 'person');
    const front = 'chrome.tabs.query({ active: true })';
    const find = `${front}.then((all) => all.find(({ url }) => url.includes('page=person')).id)`;
    const theirs = await agent.browser.connect(Number(await here.inExtension(find)) as TabId, 'person');
    const names = { person: here.name(), agent: here.name() };
    // Browsers say how a request came about only to sites that nobody can listen in on.
    const address = (name: string): string => site.url(`still.html?page=${name}`).replace(/\/\/[^:/]+/, '//localhost');
    const add = (name: string): string => `(() => {
    const link = document.createElement('a');
    Object.assign(link, { id: '${name}', target: '_blank', href: '${address(name)}', textContent: 'Go' });
    link.style.cssText = 'position: fixed; left: 0; top: 0; width: 200px; height: 100px; background: white; z-index: 9';
    document.body.append(link);
  })()`;
    await theirs.evaluate(add(names.person));
    await hands.move(x + 40, y + 40);
    await hands.click();
    const isIn = (name: string): string =>
      `${front}.then((all) => all.some(({ url, pendingUrl }) => (url || pendingUrl).includes('${name}')))`;
    await until('their new tab is in front', async () => (await here.inExtension(isIn(names.person))) === true);
    await until('the site has its request', () =>
      site.requests.some(({ path }) => path.endsWith(`page=${names.person}`)),
    );
    const remove = `chrome.tabs.remove(all.find(({ url, pendingUrl }) => (url || pendingUrl).includes('${names.person}')).id)`;
    await here.inExtension(`${front}.then((all) => ${remove}).then(() => 0)`);

    const since = Date.now();
    await theirs.evaluate(add(names.agent));
    const [opened] = await Promise.all([theirs.waitForEvent('popup'), theirs.click(`#${names.agent}`)]);
    await opened.waitForLoadState();
    assert.deepEqual(await focused(since), []);
    assert.equal(await here.inExtension(isIn('page=person')), true, 'their tab is still in front of its window');
    await opened.close();
    const [byHand = {}, byAgent] = [names.person, names.agent].map(
      (name) => site.requests.findLast(({ path }) => path.endsWith(`page=${name}`))!.headers,
    );
    // With this one Chrome says that somebody clicked, and here the click is used up.
    const { 'sec-fetch-user': clicked, ...rest } = byHand;
    assert.equal(clicked, '?1');
    assert.deepEqual({ ...byAgent }, rest);
  },
);

test(
  'the other app of the person keeps the front the whole time',
  { ...LIMIT, skip: isLinux && 'No other app.' },
  async () => {
    const { hands } = here.agent.test.display;
    const browsers = await hands.front();
    const app = await openAnotherApp();
    try {
      await until('the other app is in front', async () => {
        const now = await hands.front();
        return now !== browsers && now !== '0' && !now.includes('behind');
      });
      const own = await page(here.name(), LINKS['a link']!);
      await sleep(1_000);
      const home = await hands.front();
      const following = await hands.follow();
      for (let time = 0; time < 5; time++) {
        const [opened] = await Promise.all([own.waitForEvent('popup'), own.click('#link')]);
        await sleep(600);
        await opened.close();
      }
      following.stop();
      assert.deepEqual([...new Set(following.fronts.map(({ window }) => window))], [home]);
      await own.close();
    } finally {
      await app.close();
    }
  },
);
