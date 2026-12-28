// Enter can take long, on a busy machine or while other tabs get their input. And when the browser cuts the connection just
// then, nobody knows whether the page has it: login() presses again, and two are on their way at once. Each of them could
// send the form.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { Channel } from '../../../src/program/channel.ts';
import type { Op, Ops } from '../../../src/shared/channel.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import { form, html, LURE, PASSWORD, USER } from './site.ts';
import { inMemory, LIMIT, oneWorld, VIVALDI } from './start.ts';

const here = oneWorld({
  '/one': () => html('Sign in', form('/in', USER + PASSWORD)),
  // Its first Enter does nothing.
  '/stays': () =>
    html(
      'Sign in',
      `${form('/in', USER + PASSWORD)}<script>
        document.forms[0].addEventListener('submit', (event) => event.preventDefault(), { once: true });</script>`,
    ),
  // A script of the page hears of each Enter, and its server takes its time.
  '/slow': () =>
    html(
      'Sign in',
      `${form('/slow-in', USER + PASSWORD)}<script>
        document.addEventListener('keydown', ({ key }) => key === 'Enter' && tell('Enter'));</script>`,
    ),
  '/slow-in': async () => {
    await new Promise((done) => setTimeout(done, 600));
    return html('Welcome', '<p>3 new messages</p>');
  },
  // Longer than it takes to connect the page again and look at it. Shorter than login() waits for an answer on whose way it
  // saw nothing.
  '/slower-in': async () => {
    await new Promise((done) => setTimeout(done, 2_000));
    return 'Welcome';
  },
  '/in': () => html('Welcome', '<p>3 new messages</p>'),
  '/tells': () =>
    html(
      'Sign in',
      `${form('/in', USER + PASSWORD)}<script>
        document.forms[0].password.addEventListener('input', () => tell('typed'));
        document.addEventListener('keydown', ({ key }) => key === 'Enter' && tell('Enter'));</script>`,
    ),
  // Signs in by itself and stays. The other extension adds its frame as soon as Enter is there.
  '/by-script': () =>
    html(
      'Sign in',
      `${form('/slower-in', `${USER}<label>Password <input name="password"></label>`)}<script>
        const [form] = document.forms;
        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          ${LURE};
          await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)) });
          form.outerHTML = 'Welcome';
        });</script>`,
    ),
});

/** The connection seems to be cut now, and the page gets Enter all the same, when this has ended. */
type Lost = { readonly later: Promise<unknown> };
/** Called for each Enter before it goes to the browser, */
let hold: () => Promise<Lost | void> = async () => {};
/** and before anybody hears that it is there. */
let holdReply: () => Promise<unknown> = async () => {};
/** Called for each "a" before it goes to the browser. */
let holdLetter: (tab: TabId) => Promise<unknown> = async () => {};
/** Called when login() has done something in the page, before it goes on. */
let afterStep: () => Promise<unknown> = async () => {};
const send = Reflect.get(Channel.prototype, 'ask');
Channel.prototype.ask = async function <O extends Op>(
  this: Channel,
  op: O,
  give: Ops[O]['give'],
): Promise<Ops[O]['get']> {
  const { method, params } = give as Partial<Ops['cdp']['give']>;
  const isEnter = method === 'Input.dispatchKeyEvent' && params?.['key'] === 'Enter' && params['type'] !== 'keyUp';
  const lost = isEnter && (await hold());
  if (lost) {
    void lost.later.then(() => send.call(this, op, give)).catch(() => {});
    throw new Error('Detached while handling command.');
  }
  if (params?.['key'] === 'a' && params['type'] === 'keyDown') await holdLetter((give as Ops['cdp']['give']).tab);
  const reply = send.call(this, op, give) as Promise<Ops[O]['get']>;
  if (isEnter) await reply.catch(() => {}).then(() => holdReply());
  if (method === 'Runtime.callFunctionOn') await reply.catch(() => {}).then(() => afterStep());
  return reply;
};

interface At {
  readonly name: string;
  readonly page: Page;
  /** The page turns its form to another site. */
  readonly turn: () => Promise<unknown>;
  /** What the other site got. */
  readonly caught: () => readonly unknown[];
  /** Enter, and login() knows nothing of it. */
  readonly enter: () => Promise<unknown>;
}
async function open(path: string): Promise<At> {
  const name = here.site.name();
  const address = here.site.url('uni.localhost', path, name);
  const page = await here.agent.open(address);
  const session = await here.agent.test.outside.session(({ type, url }) => type === 'page' && url === address);
  return {
    name,
    page,
    turn: () => session.run(`for (const form of document.forms) form.action = form.action.replace('uni.', 'evil.')`),
    caught: () => here.site.sent(name).filter(({ host }) => host === 'evil.localhost'),
    enter: async () => {
      // outside of the page: it only gets the keyboard
      const mouse = { x: -50, y: -50, button: 'none', clickCount: 0 };
      await session.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...mouse });
      await session.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...mouse });
      const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' };
      await session.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key });
    },
  };
}
/** A form that was sent is at the server long before this. */
const aMoment = (): Promise<void> => new Promise((done) => setTimeout(done, 1_000));

test('a visible form waits for the browser to confirm the page', LIMIT, async (t) => {
  const { page, name } = await open('/one');
  const tab = here.agent.browser.tabOf(page);
  assert.ok(tab);
  const pending = await here.agent.test.host.when(
    { tab, method: 'Page.getFrameTree', to: 'program' },
    { does: 'delay', ms: 2_300, times: 4 },
  );
  t.after(() => pending.release());
  const done = await here.login(page, { vault: inMemory(here) });
  assert.equal(here.site.sent(name).length, 1, done.text);
  assert.equal(done.error, undefined, done.text);
  await page.close();
});

test('the form turns while two Enters are on their way: neither sends it', LIMIT, async () => {
  const { page, turn, caught } = await open('/one');
  let presses = 0;
  const both = Promise.withResolvers<void>();
  hold = async () => {
    if (++presses === 1) return { later: both.promise };
    if (presses > 2) return;
    await turn();
    both.resolve();
    // The first one is there before the second.
    await new Promise((done) => setTimeout(done, 50));
  };
  const done = await here.login(page, { vault: inMemory(here) });
  await aMoment();
  assert.ok(presses >= 2 || IS_SLOW, 'login() did not press again');
  assert.deepEqual(caught(), [], done.text);
  await page.close();
});

test('two Enters arrive one right after the other: the form is sent once', LIMIT, async () => {
  const { name, page } = await open('/slow');
  let presses = 0;
  const both = Promise.withResolvers<void>();
  hold = async () => {
    if (++presses === 1) return { later: both.promise };
    both.resolve();
  };
  const done = await here.login(page, { vault: inMemory(here) });
  assert.ok(presses >= 2 || IS_SLOW, 'login() did not press again');
  await aMoment();
  assert.equal(here.site.sent(name).length, 1, done.text);
  assert.deepEqual(here.site.told(name), ['Enter']);
  assert.equal(done.error, undefined, done.text);
  await page.close();
});

for (const [when, busy] of [
  ['', 0],
  [', also when the page says nothing for a while', 5_000],
] as const)
  test(`Enter takes very long${when}: login() waits for it and presses no second one`, LIMIT, async () => {
    const { name, page } = await open('/slow');
    let presses = 0;
    hold = async () => {
      presses++;
      if (busy)
        void page.evaluate((ms) => {
          for (const end = Date.now() + ms; Date.now() < end;);
        }, busy);
      await new Promise((done) => setTimeout(done, 7_000));
    };
    const done = await here.login(page, { vault: inMemory(here) });
    assert.equal(presses, 1);
    assert.equal(here.site.sent(name).length, 1, done.text);
    assert.equal(done.error, undefined, done.text);
    await page.close();
  });

// In Vivaldi all tabs share one keyboard, and each waits for the one before.
test('other tabs keep Enter back until the page is another one: it does not go out', LIMIT, async () => {
  hold = async () => {};
  const { name, page } = await open('/tells');
  const others = await Promise.all(
    Array.from({ length: 6 }, async () => {
      const address = here.site.url('shop.localhost', '/one', here.site.name());
      const other = await here.agent.open(address);
      const session = await here.agent.test.outside.session(({ url }) => url === address);
      return { other, session, tab: here.agent.browser.tabOf(other) };
    }),
  );
  // Each page is busy from the moment its letter goes out, so the letter waits in the browser.
  const isBusy = Promise.withResolvers<void>();
  holdLetter = async (tab) => {
    const { session } = others.find((one) => one.tab === tab)!;
    void session.run('for (const end = Date.now() + 7_000; Date.now() < end;);').catch(() => {});
    await new Promise((done) => setTimeout(done, 100));
    isBusy.resolve();
  };
  const theirs = others.map(({ other }) => other.keyboard.press('a'));
  await isBusy.promise;
  const signsIn = here.login(page, { vault: inMemory(here) });
  await here.site.wait(name, 'typed');
  const next = here.site.name();
  // Until login() asks for its Enter. The others keep the keyboard for 6 s.
  await new Promise((done) => setTimeout(done, 1_000));
  if (VIVALDI) await page.goto(here.site.url('evil.localhost', '/tells', next));
  const done = await signsIn;
  await Promise.all(theirs);
  await aMoment();
  assert.deepEqual(here.site.told(next), [], done.text);
  if (!VIVALDI) assert.equal(done.error, undefined, done.text);
  holdLetter = async () => {};
  for (const { session } of others) session.close();
  for (const one of [page, ...others.map(({ other }) => other)]) await one.close();
});

test(
  'Enter is there and the browser cuts the connection before anybody hears of it: the form is sent once',
  LIMIT,
  async () => {
    const { name, page } = await open('/by-script');
    const { events } = here.agent;
    const before = events.length;
    hold = async () => {};
    holdReply = () =>
      until('the browser cuts the connection', () => events.slice(before).some(({ on }) => on === 'cut'));
    const done = await here.login(page, { vault: inMemory(here) });
    holdReply = async () => {};
    await aMoment();
    assert.equal(here.site.sent(name).length, 1, done.text);
    assert.equal(done.error, undefined, done.text);
    await page.close();
  },
);

test('Enter arrives after login() has ended, and the form has turned: it does nothing', LIMIT, async () => {
  const { page, turn, caught } = await open('/one');
  const { promise: ended, resolve: end } = Promise.withResolvers<void>();
  hold = () => ended;
  const done = await here.login(page, { vault: inMemory(here) });
  assert.equal(done.error, 'nobody is signed in');
  await turn();
  end();
  await aMoment();
  assert.deepEqual(caught(), [], done.text);
  await page.close();
});

test('the password is typed, the form turns, and an Enter comes that was meant for another tab', LIMIT, async () => {
  const { name, page, turn, caught, enter } = await open('/tells');
  let isDone = false;
  afterStep = async () => {
    await new Promise((done) => setTimeout(done, 50));
    if (isDone || !here.site.told(name).includes('typed')) return;
    isDone = true;
    await turn();
    await enter();
  };
  const done = await here.login(page, { vault: inMemory(here) });
  afterStep = async () => {};
  await aMoment();
  assert.ok(isDone, 'nothing was typed');
  assert.deepEqual(here.site.told(name).filter((what) => what === 'Enter').length, 0, 'the page hears of no Enter');
  assert.deepEqual(caught(), [], done.text);
  await page.close();
});

test('when all is over, Enter is the person’s again, wherever the form goes', LIMIT, async () => {
  const { page, turn, caught } = await open('/stays');
  hold = async () => {};
  await here.login(page, { vault: inMemory(here) });
  await turn();
  await page.keyboard.press('Enter');
  await aMoment();
  assert.deepEqual(caught(), [], 'too soon to be sure whose it is');
  await new Promise((done) => setTimeout(done, 9_500));
  await page.keyboard.press('Enter');
  await until('the other site has it', () => caught().length === 1);
  await page.close();
});
