// What a page hears that asks the person for something, with right and wrong options. Wrong ones: the same as by hand in
// this browser. Right ones: what the browser says after Cancel. And it finds nothing in what it gave.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { type Session, until } from '../../harness/outside.ts';
import { LIMIT, windowsWorld } from './start.ts';

const here = windowsWorld();
type Seen = { got: string; isSame: boolean; click: [before: boolean, after: boolean]; rejections: string[] };

const NOT_ALLOWED = /^NotAllowedError: The operation /;
const NO_TOKEN = 'NetworkError: Error retrieving a token.';
/** Twice, because these have a `stack` too, with no line in it. */
const twice = (error: string): string => `${error} | ${error}`;
const aborted = (what: string): string =>
  twice(`AbortError: Failed to execute '${what}' on 'Window': The user aborted a request.`);
/** By hand it gives an empty list, or its window opens without anything that could be refused. */
const NO_CLICK = /^SecurityError: .*: Must be handling a user gesture/;
/** The words after Cancel, and whether the click is still there. Without a click some say no by themselves. */
const CANCEL: Readonly<Record<string, { no: string | RegExp; keeps: boolean; needsClick?: true }>> = {
  get: { no: NOT_ALLOWED, keeps: true },
  // Chrome says of a tab behind that it has no focus
  create: { no: NOT_ALLOWED, keeps: true },
  identity: { no: NO_TOKEN, keeps: true },
  digital: { no: NO_TOKEN, keeps: false, needsClick: true },
  screen: { no: 'NotAllowedError: Permission denied by user', keeps: true },
  share: { no: 'AbortError: Share canceled', keeps: false, needsClick: true },
  usb: {
    no: twice("NotFoundError: Failed to execute 'requestDevice' on 'USB': No device selected."),
    keeps: true,
    needsClick: true,
  },
  hid: { no: NO_CLICK, keeps: false, needsClick: true },
  serial: {
    no: twice("NotFoundError: Failed to execute 'requestPort' on 'Serial': No port selected by the user."),
    keeps: true,
    needsClick: true,
  },
  bluetooth: { no: 'NotFoundError: User cancelled the requestDevice() chooser.', keeps: true, needsClick: true },
  open: { no: aborted('showOpenFilePicker'), keeps: true, needsClick: true },
  save: { no: aborted('showSaveFilePicker'), keeps: true, needsClick: true },
  folder: { no: aborted('showDirectoryPicker'), keeps: true, needsClick: true },
};
const NOTHING_GIVEN = { no: NO_CLICK, keeps: false };

const url = (name: string, host = 'localhost'): string =>
  here.site.url(`windows/options.html?page=${name}`).replace('site.test', host);
const pageOf = (name: string, host?: string): Promise<Session> =>
  until('the page is there', () =>
    here.agent.test.outside.session((target) => target.type === 'page' && target.url === url(name, host)),
  );
/** Another one than where the tab began, because only some addresses may ask for all this. */
async function openByHand(address: string): Promise<void> {
  const tab = await here.persons('windows/options.html');
  await here.inExtension(`chrome.tabs.update(${tab}, { active: true, url: '${address}' }).then(() => 0)`);
  const isLoaded = `chrome.tabs.get(${tab}).then(({ status, url }) => status === 'complete' && url === '${address}')`;
  await until('the page is loaded', async () => (await here.inExtension(isLoaded)) === true);
}
async function seen(page: Session, what: string, userGesture: boolean): Promise<Seen> {
  const expression = `run(${JSON.stringify(what)})`;
  const params = { expression, awaitPromise: true, returnByValue: true, userGesture };
  const late = setTimeout(10_000, undefined, { ref: false }).then(() => assert.fail(`${what}: no answer in 10 s`));
  try {
    const { result } = (await Promise.race([page.send('Runtime.evaluate', params), late])) as {
      result: { value: Seen };
    };
    return result.value;
  } catch (error) {
    if (error instanceof assert.AssertionError) throw error;
    // a window is open, or the page is held for ever
    return { got: String(error), isSame: true, click: [userGesture, userGesture], rejections: [] };
  }
}

for (const click of [true, false])
  test(click ? 'after a click' : 'without a click', LIMIT, async () => {
    const [mine, agents] = [here.name(), here.name()];
    await openByHand(url(mine));
    const byHand = await pageOf(mine);
    const page = await here.agent.open(url(agents));
    // Both make the page ready for what it may ask. A page does not take this key for a click.
    await (click ? page.locator('button').click() : page.keyboard.press('Escape'));
    const withAgent = await pageOf(agents);
    const { right, wrong } = (await byHand.run(
      '({ right: Object.keys(right), wrong: Object.keys(wrong) })',
    )) as Readonly<Record<'right' | 'wrong', string[]>>;

    const differ: unknown[] = [];
    await withAgent.run('events.splice(0)');
    for (const what of [...right, ...wrong]) {
      const cancel = CANCEL[what.split(':')[0]!];
      const got = await seen(withAgent, what, click);
      if (got.got === 'not here') continue;
      if (wrong.includes(what) || (cancel?.needsClick && !click)) {
        const plain = JSON.stringify(await seen(byHand, what, click)).replaceAll(`page=${mine}`, `page=${agents}`);
        if (JSON.stringify(got) !== plain) differ.push({ what, got, byHand: JSON.parse(plain) as Seen });
        continue;
      }
      const { no, keeps } = /: (nothing|null)$/.test(what) ? NOTHING_GIVEN : cancel!;
      const isRight = typeof no === 'string' ? got.got === no : no.test(got.got);
      const clicks = [click, click && keeps];
      if (!isRight || !got.isSame || String(got.click) !== String(clicks) || got.rejections.length > 0)
        differ.push({ what, got, afterCancel: String(no), clicks });
    }
    assert.deepEqual(differ, []);
    // The browser tells of it with the next drawing.
    const heard = '(async () => { await new Promise((later) => setTimeout(later, 500)); return events; })()';
    assert.deepEqual(await withAgent.run(heard), [], 'nothing else happened in the page');
    byHand.close();
    withAgent.close();
    await page.close();
  });

test('a passkey of the site itself, of one above it, and of others', { timeout: 60_000 }, async () => {
  const HOST = 'shop.a-b.localhost';
  const [mine, agents] = [here.name(), here.name()];
  await openByHand(url(mine, HOST));
  const byHand = await pageOf(mine, HOST);
  const page = await here.agent.open(url(agents, HOST));
  await page.locator('button').click();
  const withAgent = await pageOf(agents, HOST);
  const ask = async (of: Session, rpId: string): Promise<string> => {
    const credentials = `navigator.credentials.get({ publicKey: { challenge, rpId: '${rpId}' } })`;
    await of.run(`void ${credentials}.catch(({ name, message }) => (globalThis.said = name + ': ' + message))`);
    // It looks for up to 10 s whether another site shares its passkeys.
    const said = await until('the browser says no', () => of.run('globalThis.said'), 20_000);
    await of.run('void delete globalThis.said');
    return String(said);
  };
  // A key of ours in its place would keep the person from using one in this page.
  await here.inExtension(`(() => {
    const { sendCommand } = chrome.debugger;
    globalThis.keys = 0;
    chrome.debugger.sendCommand = (at, method, params) => {
      if (method === 'WebAuthn.enable') globalThis.keys++;
      return sendCommand.call(chrome.debugger, at, method, params);
    };
  })()`);
  for (const right of [HOST, 'a-b.localhost']) assert.match(await ask(withAgent, right), NOT_ALLOWED, right);
  assert.equal(await here.inExtension('globalThis.keys'), 0);
  for (const wrong of ['other.invalid', 'localhost']) {
    const [plain, got] = await Promise.all([ask(byHand, wrong), ask(withAgent, wrong)]);
    assert.match(plain, /^SecurityError: /, wrong);
    assert.equal(got, plain, wrong);
  }
  byHand.close();
  withAgent.close();
  await page.close();
});
