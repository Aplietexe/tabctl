// Questions of pages, also those that a window asks the moment it opens. The page tells its server what answer it got.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { TabEvent } from '../../../src/program/browser.ts';
import { until } from '../../harness/outside.ts';
import { LIMIT, oneWorld, VIVALDI } from './start.ts';

const here = oneWorld(undefined, ({ site, agent }) => {
  if (!VIVALDI) return;
  site.before = function waitForVivaldiPopup({ pathname, search }) {
    if (pathname !== '/asks.html' || !search.includes('-opened')) return undefined;
    return until('the new window is connected', () =>
      agent.events.some((event) => event.on === 'popup' && event.attached && event.url.endsWith(pathname + search)),
    );
  };
});
afterEach(() => {
  here.agent.answers = () => false;
});

/** On Windows and macOS a window can take long to open. */
const IS_SLOW = process.platform !== 'linux';
/**
 * Chrome can need so long for a window that its page asks before the debugger is there: on some machines only for the
 * first one, on a machine of GitHub's for every one. Then the browser's own box is closed, as with Cancel. With
 * alert() Chrome closes it by itself as soon as the window goes behind, and nobody ever hears of it.
 */
const tooEarly = (since: number): boolean =>
  IS_SLOW && here.agent.events.slice(since).some((event) => event.on === 'suppressed' && event.kind === 'unknown');
const CANCELED = { alert: null, confirm: false, prompt: null };

type Asked = TabEvent & { on: 'question' };
const asked = (since: number): Asked[] =>
  here.agent.events.slice(since).filter((event): event is Asked => event.on === 'question');

test('the first window after the start that asks something goes on, and what it asked is told', LIMIT, async () => {
  const name = here.name();
  here.agent.answers = () => true;
  const page = await here.agent.open(here.site.url(`form.html?page=${name}&ask=confirm`));
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator('#open').click()]);
  await here.site.wait(`${name}-opened`, 'answered');
  await popup.locator('#count').click();
  // The page can be faster than the debugger, see `tooEarly`.
  const told = here.agent.events.filter(({ on }) => on === 'question' || on === 'suppressed');
  assert.equal(told.length, 1, JSON.stringify(told));
  await popup.close();
  await page.close();
});

for (const [kind, answer] of [
  ['alert', null],
  ['confirm', true],
  ['prompt', ''],
] as const)
  test(`a window that opens with ${kind}() is asked in time`, LIMIT, async () => {
    const name = here.name();
    const since = here.agent.events.length;
    here.agent.answers = () => true;
    const page = await here.agent.open(here.site.url(`form.html?page=${name}&ask=${kind}`));
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.locator('#open').click()]);
    const { more } = await here.site.wait(`${name}-opened`, 'answered');
    await popup.locator('#count').click();
    assert.equal(await popup.locator('#count').textContent(), '1');
    const early = tooEarly(since);
    const heard = asked(since).map(({ question }) => [question.kind, question.message]);
    if (early || (IS_SLOW && kind === 'alert' && !heard.length))
      assert.deepEqual([more, heard], [{ kind, answer: CANCELED[kind] }, []]);
    else assert.deepEqual([more, heard], [{ kind, answer }, [[kind, 'Now?']]]);
    await popup.close();
    await page.close();
  });

const EARLY = { ...LIMIT, skip: VIVALDI && 'Nothing closes the box of Vivaldi but closing the tab.' };
const metrics = { to: 'program', method: 'Performance.getMetrics' } as const;
for (const kind of ['alert', 'confirm', 'prompt'] as const)
  test(`a window that asks with ${kind}() before tabctl hears of it does not stand still`, EARLY, async (t) => {
    const name = here.name();
    const page = await here.agent.open(here.site.url(`form.html?page=${name}&ask=${kind}`));
    const since = here.agent.events.length;
    if (kind === 'prompt') {
      const held = await here.agent.test.host.when(metrics, { does: 'hold' });
      t.after(() => held.release());
    }
    const popup = page.waitForEvent('popup');
    // Open and stop the extension in one turn, before it can hear of the window.
    await here.inExtension(`{
      const opening = chrome.debugger.sendCommand({ tabId: ${here.agent.browser.tabOf(page)} }, 'Runtime.evaluate',
        { expression: "document.querySelector('#open').click()", userGesture: true });
      const end = Date.now() + 1_500; while (Date.now() < end);
      opening;
    }`);
    const opened = await popup;
    t.after(() => opened.close());
    const { more } = await here.site.wait(`${name}-opened`, 'answered');
    assert.deepEqual(more, { kind, answer: CANCELED[kind] });
    await opened.locator('#count').click();
    assert.equal(await opened.locator('#count').textContent(), '1');
    const told = here.agent.events.slice(since).filter(({ on }) => on === 'suppressed' || on === 'refused');
    assert.deepEqual(told, [{ on: 'suppressed', tab: here.agent.browser.tabOf(opened), kind: 'unknown' }]);
    assert.equal(here.site.requests.filter(({ path }) => path.includes(`${name}-opened`)).length, 1);
    await page.close();
  });

test('a slow reply from a window that asked nothing is not reported as a question', EARLY, async (t) => {
  const page = await here.agent.open(here.site.url(`form.html?page=${here.name()}`));
  const since = here.agent.events.length;
  const held = await here.agent.test.host.when(metrics, { does: 'hold', times: 1 });
  t.after(() => held.release());
  const [opened] = await Promise.all([page.waitForEvent('popup'), page.locator('#open').click()]);
  t.after(() => opened.close());
  const suppressed = here.agent.events.slice(since).filter(({ on }) => on === 'suppressed');
  assert.deepEqual(suppressed, []);
  await page.close();
});

test('a question that comes while the tab is still being connected', LIMIT, async (t) => {
  const name = here.name();
  const page = await here.agent.open(here.site.url(`form.html?page=${name}&ask=confirm`));
  const since = here.agent.events.length;
  here.agent.answers = null;
  // The program learns nothing of the connection until the question is there.
  const attach = await here.agent.test.host.when({ to: 'program', op: 'attach' }, { does: 'hold' });
  t.after(() => attach.release());
  // The page that opened the window stands still with it.
  const click = page.locator('#open').click();
  const [question] = await until('the question', () => (asked(since).length || tooEarly(since) ? asked(since) : null));
  if (!question) {
    attach.release();
    await click;
    const opened = (await here.agent.browser.call('tabs', {})).filter(({ agents }) => agents);
    await Promise.all(opened.map(({ id }) => here.agent.browser.close(id)));
    return t.skip('On this machine the page asks before the debugger is there.');
  }
  await attach.caught;
  assert.equal(here.agent.browser.pageOf(question.tab), undefined);
  await here.agent.browser.answer(question.tab, question.question.id, true);
  assert.deepEqual((await here.site.wait(`${name}-opened`, 'answered')).more, { kind: 'confirm', answer: true });
  await click;
  attach.release();
  const popup = await here.agent.browser.connect(question.tab, 'agents');
  await popup.locator('#count').click();
  assert.equal(await popup.locator('#count').textContent(), '1');
  await popup.close();
  await page.close();
});

test('a late answer cannot dismiss the next question, even with the same words', LIMIT, async (t) => {
  const { browser } = here.agent;
  const page = await here.agent.open(here.site.url('form.html'));
  t.after(() => page.close());
  const tab = browser.tabOf(page);
  assert.ok(tab);
  const method = 'Page.handleJavaScriptDialog';
  const held = await here.agent.test.host.when({ to: 'extension', method, tab }, { does: 'hold', times: 1 });
  t.after(() => held.release());
  const since = here.agent.events.length;
  here.agent.answers = null;
  const answers = page.evaluate(() => [confirm('Continue?'), confirm('Continue?')]);
  const first = await until('the first question', () => asked(since)[0]);
  const late = browser.answer(tab, first.question.id, true);
  await held.caught;
  await here.inExtension(`chrome.debugger.sendCommand({tabId: ${tab}}, '${method}', {accept: false})`);
  const second = await until('the second question', () => asked(since)[1]);
  held.release();
  await late;
  await browser.answer(tab, second.question.id, false);
  assert.deepEqual(await answers, [false, false]);
});

test('a script that listens gets the question', LIMIT, async () => {
  const name = here.name();
  here.agent.answers = () => 'scripts';
  const page = await here.agent.open(here.site.url(`form.html?page=${name}`));
  page.once('dialog', (dialog) => void dialog.accept());
  await page.locator('#ask').click();
  assert.equal((await here.site.wait(name, 'answered')).more, true);
  await page.close();
});

test('a page that asks "Leave?" is closed without a question', LIMIT, async () => {
  // Vivaldi crashes at the second one if it is asked to close such a tab as it is.
  for (let time = 0; time < (VIVALDI ? 5 : 2); time++) {
    const page = await here.agent.open(here.site.url(`form.html?leave&page=${here.name()}`));
    await page.locator('#count').click();
    const since = here.agent.events.length;
    await page.close();
    assert.deepEqual(asked(since), []);
  }
  assert.equal((await here.agent.browser.call('tabs', {})).filter(({ agents }) => agents).length, 0);
});

test('leaving such a page by an address asks', LIMIT, async () => {
  const page = await here.agent.open(here.site.url(`form.html?leave&page=${here.name()}`));
  await page.locator('#count').click();
  const since = here.agent.events.length;
  here.agent.answers = () => true;
  await page.goto(here.site.url('asks.html'));
  assert.deepEqual(
    asked(since).map(({ question }) => question.kind),
    ['beforeunload'],
  );
  await page.close();
});
