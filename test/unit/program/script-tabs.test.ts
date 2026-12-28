// What is still known of a tab that has closed: whatever it printed or saved is looked at only after that.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Browser, TabEvent } from '../../../src/program/browser.ts';
import { ScriptTabs } from '../../../src/program/script-tabs.ts';
import type { Around } from '../../../src/program/script-tabs.ts';
import { Script } from '../../../src/program/scripts/script.ts';
import { Queue } from '../../../src/program/shell/queue.ts';
import type { JobId, TabId } from '../../../src/shared/names.ts';
import { Secrets } from '../../../src/shared/secrets.ts';

const [opener, popup, inIt] = [1 as TabId, 2 as TabId, 3 as TabId];
const job = 'a' as JobId;
const never = new Promise<never>(() => {});

/** A script with a page of its own that it marked secret. */
function secretPage() {
  const heard: ((event: TabEvent) => void)[] = [];
  const browser: Partial<Browser> = {
    onEvent: (listener) => (heard.push(listener), () => {}),
    beforeEach: () => {},
    connect: () => never,
    create: () => never,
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
  return { tabs, script, hear };
}

const opens = (tab: TabId, by: TabId): TabEvent => ({
  on: 'popup',
  tab,
  opener: by,
  url: 'https://site/',
  attached: true,
});
const closes = (tab: TabId): TabEvent => ({ on: 'removed', tab });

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
