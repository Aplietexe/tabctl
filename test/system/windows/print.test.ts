// Printing: the page goes on, the agent gets what would have been printed, and neither the page nor its server hears
// more than of a print by hand.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from 'playwright-core';
import { Channel } from '../../../src/program/channel.ts';
import type { Op, Ops } from '../../../src/shared/channel.ts';
import { until } from '../../harness/outside.ts';
import { LIMIT, VIVALDI, windowsWorld, wordsOf } from './start.ts';

const here = windowsWorld();
/** What the browser answered to the program. */
const replies: string[] = [];
const ask = Reflect.get(Channel.prototype, 'ask');
let mayClose: Promise<void> = Promise.resolve();
/** The next PDF is one that the browser never finishes. */
let isNever = false;
Channel.prototype.ask = async function <O extends Op>(
  this: Channel,
  op: O,
  give: Ops[O]['give'],
): Promise<Ops[O]['get']> {
  // with this tabctl begins to close a print window
  if (JSON.stringify(give).includes('tabctlMoves')) await mayClose;
  if (isNever && 'method' in give && give.method === 'Page.printToPDF') {
    isNever = false;
    await new Promise(() => {});
  }
  const reply = (await ask.call(this, op, give)) as Ops[O]['get'];
  replies.push(JSON.stringify(reply) ?? '');
  return reply;
};

const open = (name: string): Promise<Page> => here.agent.open(here.site.url(`windows/print.html?page=${name}`));
/** The click returns when the page goes on. */
const go = (page: Page, way: string): Promise<void> => page.locator(`#go-${way.replaceAll(' ', '-')}`).click();
const works = async (page: Page): Promise<void> => {
  await page.locator('#count').click();
  assert.equal(await page.locator('#count').textContent(), '1');
};

/** A print window that stays open until `close` is called. */
async function printing(page: Page): Promise<{ readonly over: Promise<number>; close(): void }> {
  const closing = Promise.withResolvers<void>();
  mayClose = closing.promise;
  setTimeout(closing.resolve, 5_000).unref();
  await page.evaluate(
    'void setTimeout(() => { began = Date.now(); print(); over = Date.now() }, 20); began = over = 0',
  );
  // Not by Playwright: it waits for a promise of the page, and none comes while it prints.
  const asks = { tab: here.tabOf(page), method: 'Runtime.evaluate' };
  const when = async (expression: string): Promise<number> => {
    const said = await here.agent.browser.call('cdp', { ...asks, params: { expression, returnByValue: true } });
    return (said as { result: { value: number } }).result.value;
  };
  await until('it prints', async () => (await when('began')) > 0);
  const over = async (): Promise<number> => {
    await until('the page goes on', async () => (await when('over')) > 0, 10_000);
    return when('over');
  };
  return { over: over(), close: closing.resolve };
}

test('a click arrives in a tab that is in the same process as one that prints', LIMIT, async () => {
  const page = await open(here.name());
  const address = here.site.url(`windows/print.html?page=${here.name()}`);
  // Browsers keep a page in the process of the one that opened it.
  const [beside] = await Promise.all([page.waitForEvent('popup'), page.evaluate(`void open('${address}')`)]);
  await beside.waitForLoadState();
  const { x, y, width, height } = (await beside.locator('#count').boundingBox())!;
  for (let count = 1; count <= 3; count++) {
    const print = await printing(page);
    const click = beside.mouse.click(x + width / 2, y + height / 2);
    await sleep(100);
    print.close();
    await Promise.all([print.over, click]);
    assert.equal(await beside.locator('#count').textContent(), String(count));
  }
  await Promise.all([page.close(), beside.close()]);
});

/** The person is in their window, the first one. What takes the front from them comes within 20 ms, and it goes back. */
async function personHasFront(): Promise<void> {
  await sleep(300);
  await until(
    'the person has the front',
    async () => (await here.inExtension('chrome.windows.getAll().then(([{ focused }]) => focused)')) === true,
  );
}

test('the person keeps the front when a page prints that an agent has had for a while', LIMIT, async () => {
  const page = await open(here.name());
  // Right after a tab was made, whatever comes to the front goes back.
  await sleep(4_000);
  const print = await printing(page);
  await personHasFront();
  await sleep(1_500);
  print.close();
  await print.over;
  await personHasFront();
  await page.close();
});

for (const step of ['a visit', 'closing the tab'])
  test(`${step} during print preview keeps the receipt and the person in front`, LIMIT, async () => {
    const name = here.name();
    const page = await open(name);
    const tab = here.tabOf(page);
    await sleep(4_000);
    const notices = await here.agent.test.host.when({ to: 'program' }, { does: 'hold' });
    try {
      await here.inExtension(`chrome.scripting.executeScript({
        target: { tabId: ${tab} }, func: () => { setTimeout(() => print(), 0) }
      }).then(() => true)`);
      await here.site.wait(name, 'beforeprint');
      await sleep(1_500);
      // Longer than the two seconds a tab gives a file picker to close.
      setTimeout(() => notices.release(), 2_500).unref();
      if (step === 'a visit')
        await page.goto(here.site.url('form.html?page=another').replace('site.test', 'localhost'));
      else await here.agent.browser.close(tab);
      await personHasFront();
      await here.windows.over(here.script);
      const printed = here.factsOf(tab).find((fact) => fact.is === 'printed');
      assert.ok(printed);
      assert.match(wordsOf(printed), /Order 4711/);
    } finally {
      notices.release();
      await page.close();
    }
  });

// The print window of a page that was opened a moment ago lies over all tabs there, but only now and then. So what is
// checked is when the click comes.
test('in Vivaldi a click waits until the print window of any other tab is closed', LIMIT, async (t) => {
  if (!VIVALDI) return t.skip('In Chrome it lies over its own tab only.');
  const [page, other] = [await open(here.name()), await open(here.name())];
  await other.evaluate(`document.querySelector('#count').addEventListener('click', () => (clicked = Date.now()))`);
  const print = await printing(page);
  const click = other.locator('#count').click();
  await sleep(1_500);
  print.close();
  const [over] = await Promise.all([print.over, click]);
  const clicked = await other.evaluate<number>('clicked');
  assert.ok(clicked >= over, `the page went on at ${over}, and the click came at ${clicked}`);
  await Promise.all([page.close(), other.close()]);
});

test('in Vivaldi a click waits for a popup that prints before it is connected', LIMIT, async (t) => {
  if (!VIVALDI) return t.skip('In Chrome it lies over its own tab only.');
  const [page, other] = [await open(here.name()), await open(here.name())];
  await page.evaluate("document.querySelector('#go-window').addEventListener('click', () => (over = Date.now()))");
  await other.evaluate("document.querySelector('#count').addEventListener('click', () => (clicked = Date.now()))");
  const attach = await here.agent.test.host.when({ to: 'program', op: 'attach' }, { does: 'delay', ms: 4_500 });
  try {
    await Promise.all([go(page, 'window'), attach.caught.then(() => other.locator('#count').click())]);
    const over = await page.evaluate<number>('over');
    const clicked = await other.evaluate<number>('clicked');
    assert.ok(clicked >= over, `the popup finished at ${over}, and the click came at ${clicked}`);
  } finally {
    attach.release();
    await Promise.all([page.close(), other.close()]);
  }
});

test('a page that prints over and over holds up no click in another tab', LIMIT, async () => {
  const [page, other] = [await open(here.name()), await open(here.name())];
  mayClose = Promise.resolve();
  await page.evaluate('void setTimeout(() => { for (let i = 0; i < 15; i++) print(); over = Date.now() }, 20)');
  await sleep(500);
  await other.locator('#count').click();
  const clicked = Date.now();
  const over = await page.evaluate<number>('new Promise((done) => setTimeout(() => done(over)))');
  assert.ok(clicked < over, `the click came ${clicked - over} ms after the last print`);
  await Promise.all([page.close(), other.close()]);
});

for (const [way, words] of [
  ['simple', /Order 4711/],
  ['command', /Order 4711/],
  ['late', /Order 4711/],
  ['restores', /^Ticket for one moment$/],
  ['events', /Only for the paper/],
  ['frame', /^Receipt in a frame/],
  ['mail', /^Mail without scripts$/],
  ['other', /^Frame of another site$/],
  ['removed frame', /^Receipt written$/],
] as const)
  test(`print: ${way}`, LIMIT, async () => {
    const name = here.name();
    const page = await open(name);
    await go(page, way);
    const [printed] = await here.fact(page, 'printed');
    assert.match(wordsOf(printed!), words);
    assert.ok(typeof printed!.pdf === 'object' && here.given.includes(printed!.pdf.known.path), 'it goes to the agent');
    await here.site.wait(name, 'went on');
    await works(page);
    // only the turns after it
    await page.evaluate('new Promise((done) => setTimeout(done, 1200))');
    const moved = here.site.of(name, 'moved').map(({ more }) => more);
    assert.deepEqual(moved, [], 'the page hears nothing of the move that closed the window');
    await page.close();
  });

test('what was typed and drawn is in it, but no password, and the page hears both events once', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  await page.locator('#note').fill('typed by hand');
  await page.locator('#pin').fill('open sesame');
  await page.locator('#more').fill('several words');
  await page.locator('#pick').selectOption('Second');
  await page.frameLocator('#frame').locator('#inside').fill('typed in a frame');
  await until('its picture is missed', async () => (await page.locator('#missed').textContent()) === '1');
  const requests = here.site.requests.length;
  const events = here.agent.events.length;
  replies.length = 0;
  const failed: unknown[] = [];
  const off = here.agent.browser.onCdp(({ tab, method, params }) => {
    if (tab !== here.tabOf(page) && method === 'Network.loadingFailed' && params['type'] === 'Image')
      failed.push(params['errorText']);
  });
  await go(page, 'simple');
  const [printed] = await here.fact(page, 'printed');
  off();
  // The browser keeps this copy from asking a server on this computer in any case, so the count below does not judge it.
  // twice when the PDF was made in another tab too
  assert.deepEqual([...new Set(failed)], ['net::ERR_INTERNET_DISCONNECTED'], 'its picture is not asked for again');
  assert.match(replies.join(), /typed by hand/, 'this is how the copy comes');
  assert.doesNotMatch(replies.join() + JSON.stringify(here.agent.events.slice(events)), /sesame/, 'not even to us');
  const words = wordsOf(printed!);
  assert.match(words, /Missed 1 times/, 'nothing of the page runs in the copy');
  for (const part of [/typed by hand/, /several words/, /Second/, /Inside a part/, /typed in a frame/])
    assert.match(words, part);
  assert.doesNotMatch(words, /sesame/);
  assert.ok(typeof printed!.pdf === 'object');
  const pictures = execFileSync('pdfimages', ['-list', printed!.pdf.known.path]).toString();
  assert.match(pictures, /^\s+1\s/m, 'the drawing');
  await here.site.wait(name, 'went on');
  assert.equal(here.site.requests.length, requests, 'the server is asked for nothing');
  assert.equal(await page.locator('#note').inputValue(), 'typed by hand');
  const heard = here.site.of(name).map(({ what, more }) => (what === 'moved' ? `${what} ${String(more)}` : what));
  assert.deepEqual(heard, ['beforeprint', 'afterprint', 'went on']);
  await page.close();
});

test('two prints right after each other are two PDFs', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  await go(page, 'twice');
  await here.windows.over(here.script);
  const printed = await here.fact(page, 'printed', 2);
  assert.deepEqual(
    printed.map((fact) => /Order 4711|The second one/.exec(wordsOf(fact))?.[0]),
    ['Order 4711', 'The second one'],
  );
  await here.site.wait(name, 'went on');
  await works(page);
  await page.close();
});

// Its print window is there before it can be closed, and some of its frames say that they print only after the first try.
test('a window that a page opened prints twice at once, and goes on', LIMIT, async () => {
  const opener = await open(here.name());
  for (let round = 0; round < 10; round++) {
    const address = here.site.url(`windows/print.html?page=${here.name()}`);
    const [page] = await Promise.all([opener.waitForEvent('popup'), opener.evaluate(`void open('${address}')`)]);
    // until then the browser makes one of them
    await page.waitForLoadState();
    await page.evaluate("void setTimeout(() => document.querySelector('#go-twice').click())");
    const printed = await here.fact(page, 'printed', 2);
    assert.deepEqual(
      printed.map((fact) => /^(Order 4711|The second one)/.exec(wordsOf(fact))?.[0]),
      ['Order 4711', 'The second one'],
      `round ${round}`,
    );
    await works(page);
    await page.close();
  }
  await opener.close();
});

test('a PDF that the browser never finishes is made in another tab', LIMIT, async () => {
  const page = await open(here.name());
  const tabs = async (): Promise<number[]> =>
    (await here.agent.browser.call('tabs', {})).filter(({ url }) => url === page.url()).map(({ id }) => id);
  const before = await tabs();
  isNever = true;
  await go(page, 'simple');
  const [printed] = await here.fact(page, 'printed');
  assert.match(wordsOf(printed!), /Order 4711/);
  assert.equal(isNever, false);
  assert.deepEqual(await tabs(), before);
  await page.close();
});

test('the end of a script waits for its PDF', LIMIT, async () => {
  const page = await open(here.name());
  await go(page, 'simple');
  await here.windows.over(here.script);
  assert.equal(here.factsOf(here.tabOf(page)).length, 1);
  await page.close();
});

test('a page that prints while it loads', LIMIT, async () => {
  const page = await here.agent.open(here.site.url('windows/prints-at-once.html'));
  const [printed] = await here.fact(page, 'printed');
  assert.match(wordsOf(printed!), /Printed at once.*The last line/);
  await works(page);
  await page.close();
});

test('a script that makes its own PDF prints nothing', LIMIT, async () => {
  const page = await open(here.name());
  assert.ok((await page.pdf()).length > 1_000);
  await works(page);
  // By now a print would have been told.
  assert.deepEqual(here.factsOf(here.tabOf(page)), []);
  await page.close();
});
