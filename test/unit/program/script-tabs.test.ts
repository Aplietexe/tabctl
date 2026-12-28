// What is still known of a tab that has closed: whatever it printed or saved is looked at only after that.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Browser, TabEvent } from '../../../src/program/browser.ts';
import { ScriptTabs } from '../../../src/program/script-tabs.ts';
import type { Around } from '../../../src/program/script-tabs.ts';
import { Script } from '../../../src/program/scripts/script.ts';
import { Queue } from '../../../src/program/shell/queue.ts';
import { openWindows } from '../../../src/program/windows/windows.ts';
import { Name } from '../../../src/shared/answer.ts';
import type { JobId, TabId } from '../../../src/shared/names.ts';
import { Secrets } from '../../../src/shared/secrets.ts';

const [opener, popup, inIt] = [1 as TabId, 2 as TabId, 3 as TabId];
const job = 'a' as JobId;
const never = new Promise<never>(() => {});

/** A script with a page of its own that it marked secret. */
function secretPage(close: Browser['close'] = async () => {}) {
  const heard: ((event: TabEvent) => void)[] = [];
  const browser: Partial<Browser> = {
    onEvent: (listener) => (heard.push(listener), () => {}),
    beforeEach: () => {},
    connect: () => never,
    create: () => never,
    close,
    answer: async () => {},
    does: () => 'acts',
    pageOf: () => undefined,
  };
  const script = new Script({ job, text: '', at: 'here', tab: undefined, files: [] }, () => {});
  const failed = (error: unknown): never => assert.fail(String(error));
  const around: Partial<Around> = {
    browser: browser as Browser,
    secrets: new Secrets(),
    windows: { begin: async () => {} } as unknown as Around['windows'],
    queue: new Queue(failed),
    disk: { saveTabs: () => {} } as unknown as Around['disk'],
    shelf: { joined: () => {}, closed: () => {} } as unknown as Around['shelf'],
    handover: { since: () => undefined },
    scriptOf: () => script,
    got: () => {},
    failed,
  };
  const tabs = new ScriptTabs(around as Around, [], [], undefined);
  const { shell } = tabs;
  shell.send({ on: 'began', job });
  const asked = shell.make(job);
  asked.catch(() => {});
  const [ask] = shell.state.making.keys();
  assert.ok(ask !== undefined);
  shell.send({ on: 'created', for: { is: 'new', ask }, tab: opener });
  shell.send({ on: 'connected', tab: opener, attempt: shell.state.tries, address: 'about:blank' });
  shell.send({ on: 'marked secret', tab: opener });
  const hear = (...events: readonly TabEvent[]) => events.forEach((event) => heard.forEach((listen) => listen(event)));
  return { tabs, script, hear, browser: browser as Browser };
}

const opens = (tab: TabId, by: TabId): TabEvent => ({
  on: 'popup',
  tab,
  opener: by,
  url: 'https://site/',
  attached: true,
});
const closes = (tab: TabId): TabEvent => ({ on: 'removed', tab });

test('an earlier Stay does not finish a later close, even when the script retries', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const close = t.mock.fn(async () => {});
  const { tabs, hear } = secretPage(close);
  const question = { id: 1, kind: 'beforeunload', message: '', suggested: '' } as const;
  hear({ on: 'question', tab: opener, question });
  let finished = false;
  const closed = tabs.shell.close(opener).then(() => (finished = true));
  const again = tabs.shell.close(opener);
  hear({ on: 'answered', tab: opener, question: 1, accepted: false });
  await Promise.resolve();
  assert.equal(finished, false);
  assert.equal(close.mock.callCount(), 1);
  t.mock.timers.tick(10_000);
  const retry = tabs.shell.close(opener);
  assert.equal(close.mock.callCount(), 2);
  hear(closes(opener));
  await Promise.all([closed, again, retry]);
});

test('a window of a secret page is secret also once it has closed, and so is what it opened', (t) => {
  // The tabs' own alarm would keep this process waiting.
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const orders = {
    'it closed after it was announced': [opens(popup, opener), closes(popup)],
    'it closed before': [closes(popup), opens(popup, opener)],
    'the page behind it closed first': [opens(popup, opener), closes(opener), closes(popup)],
  };
  for (const [what, events] of Object.entries(orders)) {
    const { tabs, script, hear } = secretPage();
    hear(...events, opens(inIt, popup), closes(inIt));
    for (const tab of [popup, inIt]) {
      assert.equal(tabs.isSecret(tab), true, what);
      // Its script says nothing of it either.
      assert.equal(script.secretTabs.has(tab), true, what);
    }
  }
});

test('a popup asks for files and permission before it connects: only its script is told', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { tabs, script, hear, browser } = secretPage();
  const nameOf = (id: TabId) => Name.tab('here/chrome', id);
  const cdp: Parameters<Browser['onCdp']>[0][] = [];
  browser.onCdp = (listener) => (cdp.push(listener), () => {});
  browser.beforeClosing = () => {};
  openWindows(
    { browser, userOf: (id) => tabs.userOf(id), nameOf, isSecret: tabs.isSecret, secret: () => {}, gives: () => {} },
    { saved: async () => {} },
  );
  hear(opens(popup, opener));
  for (const tab of [popup, inIt]) {
    hear({ on: 'asks', tab, what: 'notifications', refused: false });
    hear({ on: 'asks', tab, what: 'save', refused: true });
    hear({ on: 'asks', tab, what: 'file without a click', refused: true });
    for (const send of cdp) send({ on: 'cdp', tab, method: 'Page.fileChooserOpened', params: { backendNodeId: 1 } });
  }
  const here = { about: 'window', tab: 'here/chrome:2' };
  const told = script.facts.map((fact) => fact.about === 'window' && { ...fact, tab: fact.tab.written() });
  assert.deepEqual(told, [
    { ...here, is: 'permission', permission: 'notifications' },
    { ...here, is: 'early file request', what: 'save', refused: true },
    { ...here, is: 'wants a file', cannot: 'no click' },
    { ...here, is: 'early file request', what: 'file', refused: false },
  ]);
});

test('stopping a script ends its wait for a silent window', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { hear, script } = secretPage();
  hear(opens(popup, opener));
  let answered = false;
  const answer = script.allFinished().then(() => (answered = true));
  await new Promise<void>((next) => setImmediate(next));
  assert.equal(answered, false);
  script.cutOff();
  await answer;
});
