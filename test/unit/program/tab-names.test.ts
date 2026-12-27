// Names of tabs in a script: the same ones that `tab` takes, and never a text that only looks like a number.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Browser } from '../../../src/program/browser.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { Secrets } from '../../../src/shared/secrets.ts';
import { callBrowser, type Here, tabIn, tabsIn } from '../../../src/program/scripts/chrome.ts';
import { SecretPages } from '../../../src/program/secret-pages.ts';

const isSecretPage = (): boolean => false;

const NAMES = [
  'mac/chrome:812',
  '[mac/chrome:812 "Inbox"]',
  '[mac/chrome:812]',
  'mac/chrome:812 "Inbox"',
  ' Mac/Chrome:812 ',
];

const MAC: Here = { at: 'mac/chrome', labels: ['Main'] };

/** What the browser is asked for. */
async function given(at: Here, ...args: unknown[]): Promise<unknown> {
  let asked: unknown;
  const browser = { call: async (_: string, give: unknown) => ((asked = give), null) } as unknown as Browser;
  await callBrowser(
    { browser, secrets: new Secrets(), isSecret: () => false, isSecretPage },
    at,
    'chrome.tabs.group',
    args,
  );
  return asked;
}

test('chrome() says of a tab marked secret no more than tabs() does', async () => {
  const about = { url: 'https://x/?key=KEY', title: 'KEY', favIconUrl: 'https://x/KEY' };
  const tabs = [812, 813].map((id) => ({ id, windowId: 1, index: 0, active: false, ...about }));
  const targets = [{ tabId: 812, attached: true, ...about }];
  const browser = { call: async () => [...tabs, ...targets] } as unknown as Browser;
  const isSecret = (tab: number): boolean => tab === 812;
  const [secret, plain, target] = (await callBrowser(
    { browser, secrets: new Secrets(), isSecret, isSecretPage },
    MAC,
    'tabs.query',
    [],
  )) as object[];
  assert.deepEqual(secret, { secret: true, id: 'mac/chrome:812', windowId: 1, index: 0, active: false });
  assert.deepEqual(plain, { id: 'mac/chrome:813', windowId: 1, index: 0, active: false, ...about });
  assert.deepEqual(target, { secret: true, tabId: 'mac/chrome:812', attached: true });
});

test('chrome() gives no address of the frames of a tab marked secret, which do not say whose they are', async () => {
  const frames = [{ frameId: 0, parentFrameId: -1, url: 'https://x/?key=KEY' }];
  const browser = { call: async () => frames } as unknown as Browser;
  const isSecret = (tab: number): boolean => tab === 812;
  const ask = (name: string): Promise<unknown> =>
    callBrowser({ browser, secrets: new Secrets(), isSecret, isSecretPage }, MAC, 'webNavigation.getAllFrames', [
      { tabId: name },
    ]);
  assert.deepEqual(await ask('mac/chrome:812'), [{ secret: true, frameId: 0, parentFrameId: -1 }]);
  assert.deepEqual(await ask('mac/chrome:813'), frames);
});

test('chrome() tells of a page that a secret tab has shown only the site, where the browser names no tab', async () => {
  const [key, other] = ['https://x.example/key?of=KEY', 'https://x.example/mine'];
  const saved: string[][] = [];
  const secret = new Set([812]);
  const around = {
    isSecret: (tab: TabId) => secret.has(tab),
    save: (known: readonly string[]) => saved.push([...known]),
  };
  const pages = new SecretPages(around, []);
  // The person was somewhere else in it before it was marked, and has another tab.
  pages.went(812 as TabId, key);
  pages.went(813 as TabId, other);
  pages.closed(812 as TabId);
  assert.ok(!JSON.stringify(saved).includes('KEY'), 'on disk it is no address');
  const says = {
    'history.search': [key, other].map((url, id) => ({ id: `${id}`, url, title: `of ${url}`, visitCount: 1 })),
    'sessions.getRecentlyClosed': [key, other].map((url) => ({
      lastModified: 1,
      tab: { windowId: 1, index: 0, sessionId: '7', url, title: `of ${url}`, favIconUrl: url },
    })),
    'downloads.search': [
      { id: 1, url: 'https://x.example/file', finalUrl: 'https://x.example/file', referrer: key, filename: '/KEY.txt' },
      { id: 2, url: other, finalUrl: other, referrer: other, filename: '/mine.txt' },
    ],
  };
  // Another program is told of what the last one saved.
  for (const known of [pages, new SecretPages(around, saved.at(-1) ?? [])])
    for (const [name, all] of Object.entries(says)) {
      const browser = { call: async () => all } as unknown as Browser;
      const knows = { secrets: new Secrets(), isSecret: () => false, isSecretPage: (url: string) => known.has(url) };
      const [ofSecret, plain] = (await callBrowser({ browser, ...knows }, MAC, name, [])) as object[];
      assert.ok(!JSON.stringify(ofSecret).includes('KEY'), name);
      assert.match(JSON.stringify(ofSecret), /"secret":true,"url":"https:\/\/x\.example\/"/, name);
      assert.deepEqual(plain, all[1], 'the history of the person is as it was');
    }
});

test('what Vivaldi notes of a tab has the address of its small picture: it is said as any other', async () => {
  const [key, mine] = ['https://x.example/key?of=KEY', 'https://ada:pw@x.example/mine'];
  const noted = (url: string): string =>
    JSON.stringify({
      group: 'g1',
      thumbnail: `chrome://vivaldi-data/thumbnail/${url.length}.jpg`,
      urlForThumbnail: url,
    });
  // The first tab is marked, and one that showed the same went to a blank page before it closed.
  const tab = { windowId: 1, index: 0, url: 'about:blank', title: 'about:blank' };
  const all = [
    { ...tab, id: 812, vivExtData: noted('https://x.example/elsewhere?of=KEY') },
    { ...tab, vivExtData: noted(key) },
    { ...tab, id: 813, vivExtData: noted(mine) },
    { ...tab, id: 814, vivExtData: '' },
  ];
  const browser = { call: async () => all } as unknown as Browser;
  const knows = {
    secrets: new Secrets(),
    isSecret: (id: TabId) => id === 812,
    isSecretPage: (url: string) => url === key,
  };
  const given = (await callBrowser({ browser, ...knows }, MAC, 'tabs.query', [])) as { vivExtData: string }[];
  const secret = JSON.stringify({ secret: true, group: 'g1' });
  const plain = noted(mine).replace('ada:pw@', '');
  const says = given.map(({ vivExtData }) => vivExtData);
  assert.deepEqual(
    says.map((one) => one.replace(/\d+\.jpg/, '')),
    [secret, secret, plain, ''].map((one) => one.replace(/\d+\.jpg/, '')),
  );
});

test('chrome() tells of a frame that the debugger could connect to only the site: it can be in a secret tab', async () => {
  const frame = { id: 'F1', type: 'other', attached: true };
  const [url, worker] = ['https://x.example/frame?of=KEY', 'https://x.example/worker.js'];
  const all = [
    { ...frame, url, title: url, faviconUrl: url },
    { ...frame, type: 'worker', url: worker, title: worker },
  ];
  const browser = { call: async () => all } as unknown as Browser;
  const knows = { secrets: new Secrets(), isSecret: () => false, isSecretPage };
  const given = await callBrowser({ browser, ...knows }, MAC, 'debugger.getTargets', []);
  assert.deepEqual(given, [{ ...frame, url: 'https://x.example/' }, all[1]]);
});

test('what a tab showed is secret from the moment that it is marked, and what it showed before is not', () => {
  const secret = new Set<TabId>();
  const pages = new SecretPages({ isSecret: (tab) => secret.has(tab), save: () => {} }, []);
  const tab = 812 as TabId;
  const [before, at, after] = ['https://x.example/before', 'https://x.example/at', 'https://x.example/after'];
  secret.add(813 as TabId);
  pages.went(813 as TabId, 'about:blank');
  assert.ok(!pages.has('about:blank'), 'every tab shows that at first');
  pages.went(tab, before);
  pages.went(tab, at);
  secret.add(tab);
  pages.went(tab, after);
  assert.deepEqual(
    [before, at, after].map((url) => pages.has(url)),
    [false, true, true],
  );
});

test('chrome() leaves out a short password that was typed in the tab, and a login in its address', async () => {
  const secrets = new Secrets();
  secrets.typed('ox7', 812 as TabId);
  const about = { url: 'https://ada:pw@x.example/ox7', title: 'My ox7' };
  const tabs = [812, 813].map((id) => ({ id, windowId: 1, index: 0, ...about }));
  const browser = { call: async () => tabs } as unknown as Browser;
  const given = await callBrowser({ browser, secrets, isSecret: () => false, isSecretPage }, MAC, 'tabs.query', []);
  const [own, other] = given as { url: string; title: string }[];
  assert.equal(own?.title, 'My (hidden, 3 characters)');
  assert.equal(own.url, 'https://x.example/(hidden, 3 characters)');
  assert.equal(other?.title, 'My ox7', 'on another page it is a word');
  assert.equal(other.url, 'https://x.example/ox7');
});

test('tab() and chrome() take a name in every way it can be copied', async () => {
  for (const name of NAMES) {
    assert.equal(tabIn(name, MAC), 812, name);
    assert.deepEqual(await given(MAC, { tabIds: [name] }, name), {
      name: 'tabs.group',
      args: [{ tabIds: [812] }, 812],
    });
  }
  const work = '[pc/chrome/Work: main:812 "see pc/chrome:99"]';
  const here: Here = { at: 'pc/chrome/Work: main', labels: ['Work: main'] };
  assert.equal(tabIn(work, here), 812);
  assert.deepEqual(await given(here, work), { name: 'tabs.group', args: [812] });
});

test('a profile answers to every name that it has had, wherever a script gives one', async () => {
  const several: Here = { at: 'mac/chrome/Home', labels: ['Main', 'Home'] };
  for (const [name, here] of [
    ['mac/chrome/Main:812', several],
    ['mac/chrome/home:812', several],
    // The other profiles are gone since, or came later.
    ['mac/chrome/Main:812', MAC],
  ] as const) {
    assert.equal(tabIn(name, here), 812, name);
    assert.deepEqual(await given(here, name), { name: 'tabs.group', args: [812] }, name);
  }
  for (const name of ['mac/chrome/Work:812', 'mac/chrome:812', 'pc/chrome/Main:812'])
    assert.equal(tabIn(name, several), undefined, `${name} can be, or is, another one`);
});

test('the tabs that a call looks into are known, wherever they stand in it', () => {
  assert.deepEqual(tabsIn([{ tabId: 'mac/chrome:812' }, 'Runtime.evaluate', { expression: 'tabId' }], MAC), [812]);
  assert.deepEqual(tabsIn([{ target: { tabId: 813, frameIds: [0] }, files: ['x.js'] }], MAC), [813]);
  assert.deepEqual(tabsIn([{ url: 'https://x.example', windowId: 814 }, 815, null, undefined], MAC), []);
});

test('one of another browser is not taken for one of here', async () => {
  for (const name of ['pc/chrome:812', 'mac/vivaldi:812', '[mac/chrome/Work:812 "Inbox"]', 'chrome:812', 'Inbox', '']) {
    assert.equal(tabIn(name, MAC), undefined, name);
    assert.deepEqual(await given(MAC, name), { name: 'tabs.group', args: [name] });
  }
});

test('a number alone is a tab for tab(), and stays a text for chrome()', async () => {
  for (const name of [812, '812', ' 812 ']) assert.equal(tabIn(name, MAC), 812);
  for (const text of ['812', 'https://a.example:812', 'about mac/chrome:812', 'mac/chrome:812 and more'])
    assert.deepEqual(await given(MAC, { title: text }), { name: 'tabs.group', args: [{ title: text }] });
});
