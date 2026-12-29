// What an answer says about the pages of a script, with a page and a browser that only play their part.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { beforeEach, test } from 'node:test';
import type { Page, Request, Response } from 'playwright-core';
import { view } from '../../../src/look/view.ts';
import { pageFacts } from '../../../src/page/facts.ts';
import type { Browser } from '../../../src/program/browser.ts';
import type { Requests } from '../../../src/program/pages.ts';
import { Doings } from '../../../src/program/report/doings.ts';
import { Script } from '../../../src/program/scripts/script.ts';
import { Name, newMark, render, write } from '../../../src/shared/answer.ts';
import { sayAll } from '../../../src/shared/facts.ts';
import type { TabId } from '../../../src/shared/names.ts';

const clean = (text: string) => text;
const MARK = newMark();

class Tab extends EventEmitter {
  readonly id: number;
  address = 'https://shop.example/start';
  rows: readonly string[] = ['one', 'two', 'three'];
  /** What it still waits for, as the watcher of requests knows it. */
  waiting: readonly Request[] = [];
  document = {};
  constructor(id: number) {
    super();
    this.id = id;
  }
  url() {
    return this.address;
  }
  isClosed() {
    return false;
  }
  async title() {
    return `Page ${this.id}`;
  }
  snapshot = () => this.rows.map((row) => `- paragraph: ${row}`).join('\n');
  mainFrame() {
    return this;
  }
  locator() {
    return { ariaSnapshot: async () => this.snapshot() };
  }
  get page() {
    return this as unknown as Page;
  }
  sends(kind: string, method: string, path: string): Request {
    const request = { url: () => `https://shop.example${path}`, method: () => method, resourceType: () => kind };
    this.emit('request', request);
    return request as unknown as Request;
  }
  /** All of the answer is there, or it broke off. */
  ends(request: Request, error?: string): void {
    Object.assign(request, { failure: () => ({ errorText: error }) });
    this.emit(error === undefined ? 'requestfinished' : 'requestfailed', request);
  }
  /** `says`: a promise is for a browser that takes long to hand it over. */
  answers(
    request: Request,
    status: number,
    headers: Record<string, string> = {},
    says: string | Promise<string> = '',
  ): void {
    const all = { 'content-type': 'text/plain', ...headers };
    const answer = { finished: async () => null, text: async () => says };
    const response = { request: () => request, status: () => status, headers: () => all, ...answer };
    this.emit('response', response as unknown as Response);
  }
}

const tabOf = (page: Page) => (page as unknown as Tab).id as TabId;
const browser = {
  tabOf,
  asks: () => false,
  openClosed: async () => {},
  read: async (_: TabId, what: unknown) =>
    what === pageFacts ? [{ status: 200, isPdf: false, values: [], pictures: [] }] : [],
} as unknown as Browser;
const requests = {
  unfinished: (page: Page) => ({ waiting: (page as unknown as Tab).waiting, coming: [] }),
  documentOf: (page: Page) => (page as unknown as Tab).document,
  isPoll: (_: Page, request: Request) => request.url().endsWith('/poll'),
  isWhole: (request: Request) => request.url().endsWith('/unread'),
} as unknown as Requests;

let doings: Doings;
let script: Script;
let tab: Tab;
let secret: Tab | undefined;
const newScript = () =>
  new Script(
    { at: 'mac/chrome', tab: undefined, files: [] } as unknown as ConstructorParameters<typeof Script>[0],
    () => {},
  );
beforeEach(() => {
  const nameOf = (_: Script, page: Page) => Name.tab('mac/chrome', tabOf(page));
  secret = undefined;
  doings = new Doings({ browser, requests, clean: () => clean, nameOf, isSecret: (_, page) => page === secret?.page });
  script = newScript();
  tab = new Tab(1);
});

const act = (run: () => void = () => {}, on = tab) =>
  doings.act(script, on.page, async () => {
    script.uses(on.page);
    run();
  });
/** Another page comes into the tab. */
function leave(): void {
  const left = doings.leaves(tab.page);
  tab.document = {};
  left();
}
/** The script looks at the page, and the look brings these of its lines. */
function look(...rows: readonly string[]): string {
  const all = view(tab.snapshot(), { clean, hidden: [], values: [] });
  const lines = rows.length ? all.filter((line) => rows.includes(line.text)) : all;
  const text = `Page\n${lines.map((line) => line.text).join('\n')}`;
  const facts = { status: 200, isPdf: false, values: [], pictures: [] };
  doings.looked(script, tab.page, { view: all, facts }, { text, lines });
  return text;
}
async function answer(open: readonly Tab[] = [tab], failed = false): Promise<readonly string[]> {
  const facts = await doings.facts(
    script,
    open.map(({ page }) => page),
    failed,
  );
  script = newScript();
  const text = render({ parts: write(sayAll(facts), clean) }, MARK).replaceAll(`${MARK} `, '');
  return text ? text.split('\n') : [];
}

test('what a look did not show is still told, and what it showed is not told again', async () => {
  await act();
  tab.rows = ['one', 'two', 'three', 'Saved', 'Card refused'];
  doings.handedOn(script, look('Saved'));
  assert.deepEqual(await answer(), ['Changed in mac/chrome:1 since before your script acted there:', '+ Card refused']);
});

for (const json of [false, true]) {
  test(`a returned slice (${json ? 'JSON' : 'plain'}) leaves the other copy, removals, navigation and late changes`, async () => {
    tab.snapshot = () => '- paragraph: Old';
    await act();
    tab.address += '#next';
    tab.snapshot = () => '- button "Pick" [ref=e1]\n- paragraph: $7\n- button "Pick" [ref=e2]\n- paragraph: $7';
    const part = look().split('button "Pick" e2')[0] ?? '';
    doings.handedOn(script, json ? JSON.stringify({ part }) : part);
    const before = tab.snapshot();
    tab.snapshot = () => before + '\n- alert: Late refusal';
    assert.deepEqual(await answer(), [
      'Changed in mac/chrome:1, now at https://shop.example/start#next, since before your script acted there:',
      '+ alert: Late refusal',
      '+ button "Pick" e2',
      '+ $7',
      '- Old',
    ]);
  });
}

test('a cut line or common words alone give no evidence that this part was seen', async () => {
  await act();
  tab.snapshot = () => '- button "Pick" [ref=e1]\n- paragraph: $70\n- paragraph: next';
  const text = look();
  doings.handedOn(script, text.slice(0, text.indexOf('0')));
  doings.handedOn(script, '$70\nnext');
  assert.deepEqual(
    (await answer()).filter((line) => line.startsWith('+')),
    ['+ button "Pick" e1', '+ $70', '+ next'],
  );
});

test('a look that shows a part leaves what the agent knew before as it was', async () => {
  doings.handedOn(script, look());
  await answer();
  tab.rows = ['one', 'three', 'four'];
  doings.handedOn(script, look('four'));
  await answer();
  await act();
  assert.deepEqual(await answer(), ['Changed in mac/chrome:1 since you last saw it:', '- two']);
});

test('without anything to compare with, the page at a look for a part of it is that', async () => {
  doings.handedOn(script, look('one'));
  await act(() => (tab.rows = ['one', 'two', 'three', 'four']));
  assert.deepEqual(await answer(), ['Changed in mac/chrome:1 since you last saw it:', '+ four']);
});

test('a look that found nothing shows nothing of the page, so when a script fails the agent gets it', async () => {
  const nothing = () => {
    const read = { text: 'Nothing on the page contains "ten".', lines: [] };
    const facts = { status: 200, isPdf: false, values: [], pictures: [] };
    const all = view(tab.snapshot(), { clean, hidden: [], values: [] });
    doings.looked(script, tab.page, { view: all, facts }, read);
    doings.handedOn(script, read.text);
  };
  nothing();
  script = newScript();
  await act();
  assert.equal((await answer([tab], true))[0], 'mac/chrome:1 is at https://shop.example/start "Page 1":');
  tab = new Tab(2);
  tab.rows = [];
  nothing();
  assert.deepEqual(await answer([tab], true), [], 'there was nothing to see');
});

test('after a look at all of the page, or at what is new in it, there is nothing left to say', async () => {
  await act(() => (tab.rows = ['one']));
  doings.handedOn(script, JSON.stringify({ page: look() }));
  assert.deepEqual(await answer(), []);
  await act(() => (tab.rows = ['one', 'two']));
  doings.handedOn(script, look('two'));
  assert.deepEqual(await answer(), []);
  await act();
  doings.handedOn(script, look('two'));
  assert.deepEqual(await answer(), ['look(page) shows no change in the text of mac/chrome:1.']);
});

test('a look that the agent did not get counts for nothing', async () => {
  await act(() => (tab.rows = ['one']));
  look();
  assert.deepEqual((await answer()).slice(1), ['- two', '- three']);
});

test('only another address is told, once', async () => {
  await act(() => (tab.address = 'https://shop.example/start#step-2'));
  assert.deepEqual(await answer(), [
    'mac/chrome:1 went to https://shop.example/start#step-2. look(page) shows no other change in the text.',
  ]);
  await act();
  assert.deepEqual(await answer(), ['look(page) shows no change in the text of mac/chrome:1.']);
});

test('of a beacon only a refusal is told', async () => {
  let sent: Request | undefined;
  await act(() => (sent = tab.sends('ping', 'POST', '/save')));
  tab.answers(sent ?? assert.fail(), 409, {}, 'Out of stock');
  assert.deepEqual(await answer(), [
    'The server refused POST /save: 409 "Out of stock" (in mac/chrome:1)',
    'look(page) shows no change in the text of mac/chrome:1.',
  ]);
  await act(() => void tab.sends('ping', 'POST', '/save'));
  assert.deepEqual(await answer(), ['look(page) shows no change in the text of mac/chrome:1.']);
});

test('an answer that still comes is told as that, unless it has no end', async () => {
  const answered = async (headers: Record<string, string>, path = '/list') => {
    await act(() => tab.answers(tab.sends('fetch', 'GET', path), 200, headers));
    return (await answer()).join(' ');
  };
  assert.equal(await answered({}), 'The answer to GET /list is still coming (in mac/chrome:1).');
  assert.equal(
    await answered({ 'content-type': 'text/event-stream' }),
    'look(page) shows no change in the text of mac/chrome:1.',
  );
  assert.equal(await answered({}, '/poll'), 'look(page) shows no change in the text of mac/chrome:1.');
  const list = tab.sends('fetch', 'GET', '/list');
  await act(() => tab.answers(list, 200));
  assert.equal(
    await answer().then((all) => all.join()),
    'look(page) shows no change in the text of mac/chrome:1.',
    'the script did not send it',
  );
});

test('what a page saves is still coming until all of its answer is there', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    let sent: Request | undefined;
    await act(() => tab.answers((sent = tab.sends('fetch', method, '/order')), 200));
    const coming = `The answer to ${method} /order is still coming (in mac/chrome:1).`;
    assert.deepEqual(await answer(), [coming]);
    for (const error of [undefined, 'net::ERR_ABORTED']) {
      await act(() => {
        tab.answers((sent = tab.sends('fetch', method, '/order')), 200);
        tab.ends(sent, error);
      });
      assert.deepEqual(
        await answer(),
        ['look(page) shows no change in the text of mac/chrome:1.'],
        'the server has it',
      );
    }
  }
  await act(() => tab.answers(tab.sends('fetch', 'POST', '/order'), 409, {}, 'No seats left'));
  assert.deepEqual(await answer(), [
    'The server refused POST /order: 409 "No seats left" (in mac/chrome:1)',
    'The answer to POST /order is still coming (in mac/chrome:1).',
  ]);
});

test('an answer that is all there is not still coming, also if the page does not read it', async () => {
  await act(() => tab.answers(tab.sends('fetch', 'POST', '/unread'), 409, {}, 'No seats left'));
  assert.deepEqual(await answer(), [
    'The server refused POST /unread: 409 "No seats left" (in mac/chrome:1)',
    'look(page) shows no change in the text of mac/chrome:1.',
  ]);
});

test('of code in the page it is told what that sent, but not what changed', async () => {
  const runs = (run: () => void) => doings.runs(script, tab.page, async () => run());
  await runs(() => {
    tab.rows = ['one'];
    tab.answers(tab.sends('fetch', 'POST', '/order'), 409, {}, 'No seats left');
    tab.sends('fetch', 'GET', '/news');
  });
  const save = tab.sends('fetch', 'PUT', '/moment-later');
  assert.deepEqual(await answer(), [
    'The server refused POST /order: 409 "No seats left" (in mac/chrome:1)',
    'No reply yet to PUT /moment-later, and the answer to POST /order is still coming (in mac/chrome:1).',
  ]);
  tab.ends(save);
  // Without anything sent, nothing is waited for.
  await runs(() => {});
  const later = new Promise<string>((next) => setTimeout(next, 0, 'later'));
  assert.deepEqual(await Promise.race([answer(), later]), []);
});

test('of a tab that a page opened it is told what that saved at once, unless one of them is secret', async (context) => {
  const opened = async () => {
    const [opener, popup] = [new Tab(1), new Tab(2)];
    doings.opened(script, popup.page, opener.page);
    popup.sends('fetch', 'GET', '/news');
    popup.answers(popup.sends('fetch', 'POST', '/unread'), 409, {}, 'No seats left');
    return { opener, popup };
  };
  const { popup } = await opened();
  popup.sends('fetch', 'POST', '/save');
  const refused = 'The server refused POST /unread: 409 "No seats left" (in mac/chrome:2)';
  assert.deepEqual(await answer([popup]), [refused, 'No reply yet to POST /save (in mac/chrome:2).']);
  for (const which of ['opener', 'popup'] as const) {
    const tabs = await opened();
    secret = tabs[which];
    assert.deepEqual(await answer([tabs.popup]), [], which);
  }
  secret = undefined;
  // What it does later by itself is not about the script.
  context.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { popup: later } = await opened();
  context.mock.timers.tick(3_000);
  later.sends('fetch', 'POST', '/beat');
  assert.ok(!(await answer([later])).join().includes('/beat'));
});

test('a tab that is closed before the server answered what code in it sent', async () => {
  await doings.runs(script, tab.page, async () => tab.sends('fetch', 'POST', '/order'));
  await doings.closing(script, tab.page);
  assert.deepEqual(await answer([]), [
    'Your script closed mac/chrome:1 before the server answered POST /order. Whether it went through is not known.',
  ]);
});

test('of a tab that the script closed, what it had looked at is not told again', async () => {
  const close = async (...rows: readonly string[]) => {
    tab.rows = ['one', 'two', 'three'];
    await act(() => (tab.rows = ['one', 'Saved', 'Card refused']));
    const text = look(...rows);
    await doings.closing(script, tab.page);
    return text;
  };
  doings.handedOn(script, await close());
  assert.deepEqual(await answer([]), []);
  tab = new Tab(2);
  doings.handedOn(script, await close('Saved', 'one'));
  assert.deepEqual(await answer([]), [
    'Changed in mac/chrome:2 since before your script acted there:',
    '+ Card refused',
    '- two',
    '- three',
  ]);
  tab = new Tab(3);
  await close();
  assert.equal((await answer([])).length, 5, 'the agent did not get that look');
});

test('a refusal is told also from an address that took long before', async () => {
  await act(() => tab.answers(tab.sends('fetch', 'POST', '/poll'), 500, {}, 'Out of stock'));
  assert.match((await answer()).join(), /refused POST \/poll: 500 "Out of stock"/);
});

test('the reason of a refusal is told, also when the browser is slow to hand over an answer that has come', async () => {
  const slow = new Promise<string>((say) => setTimeout(() => say('Out of stock'), 1_300));
  await act(() => tab.answers(tab.sends('fetch', 'POST', '/order'), 403, {}, slow));
  assert.match((await answer()).join(), /refused POST \/order: 403 "Out of stock"/);
});

test('a page that is left while it is still being read is not what the next one is compared with', async () => {
  const { promise, resolve } = Promise.withResolvers<string>();
  tab.snapshot = () => assert.fail();
  const shown = tab.locator().ariaSnapshot;
  tab.locator = () => ({ ariaSnapshot: () => promise });
  const acting = act();
  leave();
  resolve('- paragraph: old');
  await acting;
  tab.locator = () => ({ ariaSnapshot: shown });
  tab.snapshot = () => '- paragraph: new';
  await act(() => (tab.snapshot = () => '- paragraph: newer'));
  assert.deepEqual((await answer()).slice(1), ['+ newer', '- new']);
});

test('a page that is left after an action is shown as it is now, and nothing is said of what cannot be known', async () => {
  await act();
  leave();
  Object.assign(tab, { address: 'https://shop.example/next', rows: ['new'] });
  assert.deepEqual(await answer(), [
    'After what your script did in mac/chrome:1, a page was loaded there. What had changed until then is not known. It is now at https://shop.example/next:',
    'new',
  ]);
  await act();
  assert.deepEqual(
    await answer(),
    ['look(page) shows no change in the text of mac/chrome:1.'],
    'the agent has seen that one',
  );
});

test('goForward() with nowhere to go loads nothing, and so does another place of the same page', async () => {
  await act(() => (tab.rows = ['one', 'two', 'three', 'Sent']));
  doings.leaves(tab.page)();
  assert.deepEqual(await answer(), ['Changed in mac/chrome:1 since before your script acted there:', '+ Sent']);
});

test('only the same reading, or a look at all, takes back that something was read too early', async () => {
  const unfinished = async (...whats: readonly (string | undefined)[]) => {
    tab.waiting = [tab.sends('fetch', 'GET', '/list')];
    doings.hasRead(script, tab.page, whats[0]);
    tab.waiting = [];
    for (const what of whats.slice(1)) doings.hasRead(script, tab.page, what);
    return (await answer()).length;
  };
  assert.equal(await unfinished('innerText #rows', 'title'), 1);
  assert.equal(await unfinished(undefined, 'title'), 1);
  assert.equal(await unfinished('innerText #rows', 'title', 'innerText #rows'), 0);
  assert.equal(await unfinished('innerText #rows', undefined), 0);
  assert.equal(await unfinished(undefined, undefined), 0);
});

test('of one page it is said once that it was not finished, with all that it waited for', async () => {
  const [list, news] = ['/list', '/news'].map((path) => tab.sends('fetch', 'GET', path)) as [Request, Request];
  tab.waiting = [list];
  doings.hasRead(script, tab.page, 'title');
  tab.waiting = [list, news];
  doings.hasRead(script, tab.page, 'innerText #rows');
  assert.deepEqual(await answer(), [
    'Read of https://shop.example/start may be incomplete. Pending GET /list, GET /news.',
  ]);
});

test('what was still to come is told of each page that was read, and only as the last reading left it', async () => {
  const request = tab.sends('fetch', 'GET', '/list');
  const page = (address: string, waiting: readonly Request[]) => {
    Object.assign(tab, { address, waiting, document: {} });
    doings.hasRead(script, tab.page);
  };
  page('https://shop.example/a', [request]);
  page('https://shop.example/b', [request]);
  tab.waiting = [];
  doings.hasRead(script, tab.page);
  page('https://shop.example/c', []);
  assert.deepEqual(await answer(), ['Read of https://shop.example/a may be incomplete. Pending GET /list.']);
});

test('the same abbreviated URL in two tabs is told apart by tab name', async () => {
  const tabs = [tab, new Tab(2)];
  for (const t of tabs) {
    t.address += '?ids=' + String(t.id).repeat(100);
    t.waiting = [t.sends('fetch', 'GET', '/feed')];
    doings.hasRead(script, t.page);
  }
  assert.deepEqual(
    await answer(tabs),
    tabs.map(
      (t) => `Read of https://shop.example/start?ids=… in mac/chrome:${t.id} may be incomplete. Pending GET /feed.`,
    ),
  );
});

test('a script that failed shows the page where it did, one more, and names the others', async () => {
  const tabs = [1, 2, 3, 4].map((id) => new Tab(id));
  const [first, second, , last] = tabs as [Tab, Tab, Tab, Tab];
  first.rows = Array.from({ length: 400 }, (_, i) => `row ${i}`);
  await act(() => {}, second);
  await act(() => (first.rows = [...first.rows, 'Card refused']), first);
  const said = await answer(tabs, true);
  assert.deepEqual(
    said.filter((line) => line.includes('mac/chrome')),
    [
      'mac/chrome:1 is at https://shop.example/start "Page 1":',
      'Changed in mac/chrome:1 since before your script acted there:',
      'mac/chrome:2 is at https://shop.example/start "Page 2":',
      '2 more pages are open that you have not seen: mac/chrome:4, mac/chrome:3. To see one, pass its name as `tab` and return look(page).',
    ],
  );
  assert.ok(said.includes('+ Card refused'), 'below what is shown of the page');
  last.snapshot = () => assert.fail('it cannot be read');
  assert.match((await answer([last], true)).join(), /^One more page is open that you have not seen: mac\/chrome:4\. /);
});
