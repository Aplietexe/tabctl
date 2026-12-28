// What else happens in a page that an agent uses, and that the program hears of it.
import assert from 'node:assert/strict';
import { copyFileSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { PARTS, type Tell } from '../../../src/page/own-world/parts.ts';
import type { TabEvent } from '../../../src/program/browser.ts';
import { until } from '../../harness/outside.ts';
import { LIMIT, oneWorld, SOON_MS } from './start.ts';

const here = oneWorld();

type Kind = TabEvent['on'];
const told = <K extends Kind>(since: number, kind: K): (TabEvent & { on: K })[] =>
  here.agent.events.slice(since).filter((event): event is TabEvent & { on: K } => event.on === kind);

test('our own script world is there before the page, which cannot see it or speak through it', LIMIT, async () => {
  const atStart = (tell: Tell): void => tell('at the start', [location.hostname, document.scripts.length]);
  (PARTS as (typeof atStart)[]).push(atStart);
  const name = here.name();
  try {
    const since = here.agent.events.length;
    const page = await here.agent.open(here.site.url(`first.html?page=${name}`));
    for (const one of [name, `${name}-frame`])
      assert.deepEqual((await here.site.wait(one, 'found')).more, [], 'what the page found');
    // The blank page before it has our world too, and no address.
    const said = () => told(since, 'said').filter(({ more }) => Array.isArray(more) && more[0] !== '');
    await until('page and frame have told', () => said().length >= 2);
    // The frame is a process of its own, so either can be the first.
    assert.deepEqual(
      said()
        .map(({ what, more }) => JSON.stringify([what, more]))
        .toSorted(),
      ['["at the start",["other.test",0]]', '["at the start",["site.test",0]]'],
    );
    // And again after the tab was let go.
    const { browser } = here.agent;
    const tab = browser.tabOf(page)!;
    await browser.letGo(tab);
    const later = here.agent.events.length;
    await page.reload();
    await here.site.wait(`${name}-frame`, 'found');
    const again = () => told(later, 'said').filter(({ what }) => what === 'at the start');
    await until('both have told', () => again().length >= 2);
    await page.close();
  } finally {
    (PARTS as (typeof atStart)[]).pop();
  }
});

test('reading a page is no click for it, and a click made in the page is one', LIMIT, async () => {
  const page = await here.agent.open(here.site.url('form.html'));
  const clicked = (): Promise<unknown> => page.evaluate('navigator.userActivation.hasBeenActive');
  await page.locator('#count').textContent();
  assert.equal(await clicked(), false);
  await here.agent.browser.quietly(() => page.evaluate("document.getElementById('count').click()"));
  assert.equal(await clicked(), false);
  await page.evaluate("document.getElementById('count').click()");
  assert.equal(await clicked(), true);
  await page.close();
});

test('the console is heard only while somebody listens', LIMIT, async () => {
  const { browser } = here.agent;
  const page = await here.agent.open(here.site.url(`first.html?page=${here.name()}`));
  const tab = browser.tabOf(page)!;
  // what a page can notice of it
  const noticed = (): Promise<unknown> => page.evaluate('isHeard()');
  const heard: string[] = [];
  page.on('console', (message) => heard.push(message.text()));
  await page.evaluate("console.log('before')");
  assert.equal(await noticed(), false);
  await browser.hearConsole(tab, true);
  assert.equal(await noticed(), true);
  await page.evaluate("console.log('while')");
  await until('the console', () => heard.includes('while'));
  await browser.hearConsole(tab, false);
  await page.evaluate("console.log('after')");
  assert.equal(await noticed(), false);
  assert.ok(!heard.includes('after'), heard.join());
  await page.close();
});

test('a download reaches the script', LIMIT, async () => {
  const { browser } = here.agent;
  const local = (path: string): string => here.site.url(path).replace('site.test', '127.0.0.1');
  const page = await here.agent.open(local('form.html'));
  await page.setContent(`<a download="note.txt" href="${local('say.js')}">Note</a>`);
  const since = here.agent.events.length;
  const coming = page.waitForEvent('download');
  await page.locator('a').click();
  // What the next layer does: it says that a script may have it, and where the file is.
  const [begins] = await until('the page says it', () => {
    const all = told(since, 'pageDownload');
    return all.length > 0 && all;
  });
  browser.downloadStarted(begins!.tab, begins!);
  const file = await until('the file is there', () => {
    const { state, filename } = told(since, 'download').at(-1)?.item ?? {};
    return state === 'complete' && typeof filename === 'string' && filename;
  });
  copyFileSync(file, `${browser.downloads}/${begins!.guid}`);
  browser.downloadEnded(begins!.guid, true);
  const download = await coming;
  assert.equal(download.suggestedFilename(), 'note.txt');
  const own = await download.path();
  assert.equal(readFileSync(own, 'utf8'), readFileSync(new URL('../../site/say.js', import.meta.url), 'utf8'));
  await page.close();
});

// On a slow Windows that was one of ten.
test('a window that is only there for a download is refused and gone before the debugger is there', LIMIT, async () => {
  const local = (path: string): string => here.site.url(path).replace('site.test', '127.0.0.1');
  const page = await here.agent.open(local('form.html'));
  await page.setContent(`<a target="_blank" href="${local('say.js?save')}">Save</a>`);
  await here.inExtension(`(() => {
    const { attach } = chrome.debugger;
    chrome.debugger.attach = async (...given) => {
      chrome.debugger.attach = attach;
      await new Promise((done) => setTimeout(done, 1_000));
      return attach.apply(chrome.debugger, given);
    };
  })()`);
  const since = here.agent.events.length;
  await page.locator('a').click();
  await until('the window is gone', () => told(since, 'removed').length > 0);
  const [window] = told(since, 'popup');
  assert.equal(window?.attached, false);
  assert.equal(window.opener, here.agent.browser.tabOf(page));
  const about = here.agent.events
    .slice(since)
    .filter((event) => ('tab' in event && event.tab === window.tab) || (event.on === 'download' && event.created));
  // The word before the list: with that the file is this page's.
  assert.deepEqual(
    // On a slow Windows it can still be there when the debugger comes, a second later.
    about.map(({ on }) => on).filter((on) => on !== 'appeared' && on !== 'cut'),
    ['popup', 'refused', 'pageDownload', 'download', 'removed'],
  );
  assert.equal(told(since, 'pageDownload')[0]?.name, 'saved.txt');
  await page.close();
});

// Its first, empty document keeps our script world alive when the real page comes, but not what that world listens to.
for (const late of [0, 700])
  test(
    `a window that a page opened takes a click and tells of a download (its page comes after ${late} ms)`,
    LIMIT,
    async () => {
      const name = here.name();
      const local = (path: string): string => here.site.url(path).replace('site.test', '127.0.0.1');
      const page = await here.agent.open(local('still.html'));
      const url = JSON.stringify(local(`still.html?page=${name}&late=${late}`));
      const [popup] = await Promise.all([page.waitForEvent('popup'), page.evaluate(`void window.open(${url})`)]);
      await popup.locator('#save').waitFor();
      const from = Date.now();
      await popup.locator('#save').click();
      await here.site.wait(name, 'clicked');
      const took = Date.now() - from;
      assert.ok(took < SOON_MS, `the click came after ${took} ms`);
      const since = here.agent.events.length;
      await popup.evaluate(
        "Object.assign(document.createElement('a'), { href: 'say.js', download: 'note.txt' }).click()",
      );
      const said = () => told(since, 'said').filter(({ what }) => what === 'download');
      await until('the window tells of the download', () => said().length > 0);
      assert.deepEqual(
        said().map(({ more }) => more),
        [local('say.js')],
      );
      await popup.close();
      await page.close();
    },
  );

test('a server that sends on to an app is told of, and the page goes on', LIMIT, async () => {
  const page = await here.agent.open(here.site.url('form.html'));
  const since = here.agent.events.length;
  await page.goto(here.site.url('go?to=someapp://meeting/1')).catch(() => {});
  const [app] = await until('the link to the app', () => {
    const all = told(since, 'toApp');
    return all.length > 0 && all;
  });
  assert.equal(app!.url, 'someapp://meeting/1');
  await page.goto(here.site.url('form.html'));
  await page.locator('#count').click();
  assert.equal(await page.locator('#count').textContent(), '1');
  await assert.rejects(page.goto('someapp://meeting/1'), /opens an app and not a page/);
  assert.equal(await page.locator('#count').textContent(), '1');
  await page.close();
});

test('going back to a page that the browser kept, also one from before tabctl', LIMIT, async () => {
  const { browser } = here.agent;
  const name = here.name();
  // As a page of the person is: loaded, and left again, while no agent used the tab. Chrome loads this one again, because
  // the extension changes its rules when a tab is connected. Our own world would be missing otherwise.
  const tab = await here.persons(`kept.html?page=${name}`);
  await here.site.wait(name, 'shown');
  await here.inExtension(
    `chrome.tabs.update(${tab}, { url: ${JSON.stringify(here.site.url('form.html?page=next'))} })`,
  );
  await here.site.wait('next', 'ready');
  const page = await browser.connect(tab, 'person');
  for (const turn of [1, 2, 3]) {
    const since = here.agent.events.length;
    await page.goBack();
    assert.match(page.url(), /kept\.html/);
    await page.locator('#count').click();
    for (const title of ['near', 'apart'])
      assert.equal(await page.frameLocator(`[name=${title}]`).locator('h1').textContent(), title);
    assert.equal(page.frames().length, 3);
    // Our own world is in it.
    const { session: _, world } = await until('our world', () => browser.ownWorld(tab));
    const params = { contextId: world, expression: `typeof tabctlSay + location.pathname`, returnByValue: true };
    const { result } = await browser.cdp(tab, 'Runtime.evaluate', params);
    assert.equal((result as { value?: unknown }).value, 'function/kept.html');
    assert.deepEqual(told(since, 'cut'), []);
    await page.goForward();
    assert.match(page.url(), /form\.html/, `turn ${turn}`);
  }
  const kept = here.site.of(name, 'shown').filter(({ more }) => more === true);
  assert.ok(kept.length > 0, 'the browser kept the page');
  await browser.close(tab);
});

test(
  'a frame that never answers the extension, as now and then the one inside a PDF: the page is read all the same',
  LIMIT,
  async () => {
    const page = await here.agent.open(here.site.url('form.html'));
    await page.evaluate(`document.body.append(document.createElement('iframe'))`);
    const tab = here.agent.browser.tabOf(page);
    await here.inExtension(`(async () => {
    const { scripting, webNavigation } = chrome;
    const [empty] = (await webNavigation.getAllFrames({ tabId: ${tab} })).filter(({ url }) => url === 'about:blank');
    const run = (globalThis.run = scripting.executeScript);
    scripting.executeScript = (what) =>
      what.target.allFrames || what.target.frameIds?.includes(empty.frameId) ? new Promise(() => {}) : run.call(scripting, what);
  })()`);
    try {
      const opened = here.agent.browser.openClosed(page.mainFrame(), 200).then(() => 'read');
      assert.equal(await Promise.race([opened, sleep(10_000, 'waits for ever')]), 'read');
    } finally {
      await here.inExtension('void (chrome.scripting.executeScript = globalThis.run)');
    }
    await page.close();
  },
);

test('an address where nobody answers', LIMIT, async () => {
  const page = await here.agent.open(here.site.url('form.html'));
  const since = here.agent.events.length;
  await assert.rejects(page.goto('http://127.0.0.1:9/'), /ERR_/);
  await until('it is told', () => told(since, 'refused').some(({ url }) => url === 'http://127.0.0.1:9/'));
  await page.close();
});

for (const kind of ['agent', 'person', 'pastWarning', 'pastWarning on another host', 'pastWarning with a new route'])
  test(`removing a route between a request being paused and announced lets it go on (${kind})`, LIMIT, async (t) => {
    const { browser, test: machine } = here.agent;
    const start = `form.html?page=${here.name()}`;
    const page =
      kind === 'person'
        ? await browser.connect(await here.persons(start), 'person')
        : await here.agent.open(here.site.url(start).replace('site.test', '127.0.0.1'));
    const tab = browser.tabOf(page)!;
    const path = `/form.html?page=${here.name()}`;
    const url = new URL(path, page.url()).href;
    const replace = kind === 'pastWarning with a new route';
    const next = `${url}-next`;
    const local = kind === 'pastWarning' || replace;
    const host = local ? url : here.site.url(start);
    const back = kind.startsWith('pastWarning') ? await browser.pastWarning(tab, host) : undefined;
    const outside = await machine.outside.session((target) => target.url === page.url());
    t.after(() => outside.close());
    t.after(() => page.close());
    await page.route(url, (route) => route.abort());
    const late = await machine.host.when({ to: 'program', tab, method: 'Network.requestWillBeSent' }, { does: 'hold' });
    const paused = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    const off = browser.onCdp(({ tab: id, method, params }) => {
      if (id !== tab || method !== 'Fetch.requestPaused') return;
      const address = (params['request'] as { url: string }).url;
      if (address === url) paused.resolve();
      if (address === next) second.resolve();
    });
    t.after(off);
    const result = outside.run(`fetch(${JSON.stringify(path)}, { method: 'POST' }).then(r => r.status)`);
    try {
      await paused.promise;
      if (kind === 'person') {
        assert.equal(browser.does(tab), 'reads');
        await browser.use(tab, 'acts');
      }
      if (replace) {
        const drain = await machine.host.when({ to: 'program', op: 'sync' }, { does: 'hold', times: 1 });
        t.after(() => drain.release());
        const removed = page.unrouteAll();
        await drain.caught;
        const during = page.evaluate((where) => fetch(where).then((r) => r.status), next);
        await second.promise;
        const announced = page.waitForRequest(next);
        late.release();
        await announced;
        await page.route(next, (route) => route.fulfill({ status: 209 }));
        drain.release();
        await removed;
        assert.equal(await during, 200);
      } else await page.unrouteAll();
    } finally {
      late.release();
    }
    assert.equal(await result, 200);
    if (replace) assert.equal(await outside.run(`fetch(${JSON.stringify(next)}).then(r => r.status)`), 209);
    await back?.();
    const posts = here.site.requests.filter((request) => request.path === path);
    assert.equal(posts.length, 1);
    assert.equal(posts[0]!.method, 'POST');
    // Chrome adds this header only when it sends the request itself to a trustworthy host.
    if (kind !== 'person') assert.equal(posts[0]!.headers['sec-fetch-mode'], local ? undefined : 'cors');
  });

test('removing a route cannot send a POST the page already cancelled', LIMIT, async (t) => {
  const { browser } = here.agent;
  const page = await here.agent.open(here.site.url('form.html').replace('site.test', '127.0.0.1'));
  const path = `/form.html?page=${here.name()}`;
  const url = new URL(path, page.url()).href;
  const back = await browser.pastWarning(browser.tabOf(page)!, url);
  t.after(async () => {
    await back();
    await page.close();
  });
  await page.route(url, () => page.evaluate(() => void dispatchEvent(new Event('cancel'))));
  const result = await page.evaluate(async (url) => {
    const controller = new AbortController();
    addEventListener('cancel', () => controller.abort(), { once: true });
    return fetch(url, { method: 'POST', signal: controller.signal }).then(
      (response) => response.status,
      (error: DOMException) => error.name,
    );
  }, url);
  assert.equal(result, 'AbortError');
  await page.unrouteAll();
  await page.evaluate(() => fetch('/form.html').then((r) => r.status));
  assert.equal(
    here.site.requests.some((request) => request.path === path),
    false,
  );
});

test('what the page is asking its server for goes on when the tab is let go', LIMIT, async () => {
  const name = here.name();
  const { browser } = here.agent;
  const page = await here.agent.open(here.site.url(`form.html?page=${name}`));
  const waits = `fetch('/slow?text=late').then((r) => r.text()).then((text) => say('got', text))`;
  await page.evaluate(`void ${waits}`);
  await browser.letGo(browser.tabOf(page)!);
  assert.equal((await here.site.wait(name, 'got')).more, 'late');
  await page.close();
});

test('a private window is not there for tabctl', LIMIT, async () => {
  const url = here.site.url('form.html?page=private');
  await here.inExtension(
    `chrome.windows.create({ incognito: true, focused: false, url: ${JSON.stringify(url)} }).then(() => 0, () => 0)`,
  );
  await here.site.wait('private', 'ready');
  const tabs = await here.agent.browser.call('tabs', {});
  assert.ok(!tabs.some((tab) => tab.url.includes('private')), 'it is in the list');
});

test('the browser knows every permission that the extension asks for', LIMIT, async () => {
  const missing = `chrome.permissions.getAll().then(({ permissions }) =>
    chrome.runtime.getManifest().permissions.filter((name) => !permissions.includes(name)))`;
  assert.deepEqual(await here.inExtension(missing), []);
});
