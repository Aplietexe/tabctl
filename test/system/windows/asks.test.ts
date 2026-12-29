// Pages that ask the person for something. The permissions wait and the agent is told, the rest is told no, and in both
// cases the page goes on and can see nothing of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FrameLocator, Page } from 'playwright-core';
import type { ForPerson, Permission } from '../../../src/shared/facts/window.ts';
import { until } from '../../harness/outside.ts';
import { SOON_MS } from '../../harness/patience.ts';
import { LIMIT, windowsWorld } from './start.ts';

const here = windowsWorld();
/** What browsers count as secure without a certificate. The second one is another site. */
const secure = (path: string, host = 'localhost'): string => here.site.url(path).replace('site.test', host);
const open = (name: string, more = ''): Promise<Page> =>
  here.agent.open(secure(`windows/wants.html?page=${name}${more}`));
const go = (page: Page | FrameLocator, want: string): Promise<void> =>
  page.locator(`#${want.replaceAll(' ', '-')}`).click();

async function goesOn(page: Page, name: string): Promise<void> {
  await page.locator('#count').click();
  assert.equal(await page.locator('#count').textContent(), '1');
  assert.equal(here.site.of(name, 'ready').length, 1, 'how often it was loaded');
}
const asked = async (page: Page, count = 1): Promise<ForPerson[]> =>
  (await here.fact(page, 'only a person', count)).map(({ asks }) => asks);
const got = async (name: string): Promise<unknown> => (await here.site.wait(name, 'got')).more;

const settle = (setting: string, to: 'ask' | 'allow'): Promise<unknown> =>
  here.agent.browser.call('api', {
    name: `contentSettings.${setting}.set`,
    args: [{ primaryPattern: secure('*'), setting: to }],
  });

const isAllowed = (page: Page): Promise<boolean> =>
  page.evaluate(async () => (await navigator.permissions.query({ name: 'geolocation' })).state === 'granted');

/** Else the browser says no by itself, without a question: `User denied Geolocation`. */
const PLACE = {
  ...LIMIT,
  skip:
    process.platform === 'darwin' &&
    'macOS lets a browser know the place only after a person has allowed it in the settings.',
};

for (const [want, permission] of [
  ['location', 'location'],
  ['watch', 'location'],
  ['notifications', 'notifications'],
  ['clipboard', 'clipboard'],
] as const satisfies [string, Permission][])
  test(`permission: ${want}`, permission === 'location' ? PLACE : LIMIT, async () => {
    const name = here.name();
    const page = await open(name);
    await go(page, want);
    const facts = await here.fact(page, 'permission');
    assert.deepEqual(
      facts.map((fact) => fact.permission),
      [permission],
    );
    await goesOn(page, name);
    assert.deepEqual(here.site.of(name, 'got'), [], 'it waits');
    // As the agent is told to do it: allow it, then load the page again.
    await settle(permission, 'allow');
    // On Windows a browser learns only some time after its start whether Windows lets it know the place.
    if (permission === 'location') await until('the browser allows it', () => isAllowed(page), 50_000);
    await page.reload();
    if (permission === 'location') await page.context().setGeolocation({ latitude: 1, longitude: 2 });
    await go(page, want);
    assert.deepEqual(await got(name), [want, 'yes', true]);
    assert.equal(here.factsOf(here.tabOf(page)).length, 1, 'nothing is open any more, so nothing is told');
    await settle(permission, 'ask');
    await page.close();
  });

test('an external script requests permission before its breakpoint is set', LIMIT, async () => {
  const page = await here.agent.open(secure('form.html'));
  const tab = here.tabOf(page);
  let script = `window.available = [navigator.clipboard, navigator.mediaDevices];
    window.paste = () => navigator.clipboard.readText();
    window.video = () => navigator.mediaDevices.getUserMedia({video:true});
    document.title = 'Checked'`;
  const read = `navigator.clipboard.readText().then(() => document.title = 'Read', e => document.title = e.name);
    document.title = 'Asked'`;
  await page.route('**/early*', (route) =>
    route.request().resourceType() === 'script'
      ? route.fulfill({ contentType: 'text/javascript', body: script })
      : route.fulfill({ contentType: 'text/html', body: '<script src="/early.js"></script>' }),
  );
  await here.inExtension(`(() => {
    const { sendCommand } = chrome.debugger;
    const pending = Promise.withResolvers();
    globalThis.resumeSetup = () => { chrome.debugger.sendCommand = sendCommand; pending.resolve(); };
    chrome.debugger.sendCommand = async (at, method, params) => {
      if (at.tabId === ${tab} && method === 'Debugger.setBreakpointOnFunctionCall') await pending.promise;
      return sendCommand.call(chrome.debugger, at, method, params);
    };
  })()`);
  try {
    await page.goto(secure('earlycheck'));
    assert.equal(await page.title(), 'Checked');
    assert.deepEqual(await here.agent.browser.call('earlyPermissions', { tab }), []);
    script = read;
    await page.goto(secure('early'));
    assert.equal(await page.title(), 'Asked');
    assert.deepEqual(await here.agent.browser.call('earlyPermissions', { tab }), ['clipboard']);
    assert.deepEqual(here.factsOf(tab), []);
  } finally {
    await here.inExtension('resumeSetup()');
    await page.close();
  }
});

test('permission: camera and microphone together', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  await go(page, 'camera');
  const facts = await here.fact(page, 'permission', 2);
  assert.deepEqual(facts.map((fact) => fact.permission).toSorted(), ['camera', 'microphone']);
  await goesOn(page, name);
  assert.deepEqual(here.site.of(name, 'got'), [], 'it waits');
  await page.close();
});

const AT_ONCE = '&at-once=passkey';
// The browser's own words after Cancel. Some errors have a `stack`, with no line in it, and the page says that too.
const NOT_ALLOWED =
  'NotAllowedError: The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.';
const NO_DEVICE = "NotFoundError: Failed to execute 'requestDevice' on 'USB': No device selected.".repeat(2);
const NO_SCREEN = 'NotAllowedError: Permission denied by user';
const NO_CLICK = /^SecurityError: .*Must be handling a user gesture/;
for (const [want, asks, error] of [
  ['passkey', 'passkey', NOT_ALLOWED],
  ['signal', 'passkey', NOT_ALLOWED],
  // Chrome says of a tab behind that it has no focus
  ['new passkey', 'passkey', /^NotAllowedError: The operation /],
  ['signin', 'signin', 'NetworkError: Error retrieving a token.'],
  ['screen', 'screen', NO_SCREEN],
  ['usb', 'usb', NO_DEVICE],
  ['device', 'usb', NO_CLICK],
  [
    'serial',
    'serial',
    "NotFoundError: Failed to execute 'requestPort' on 'Serial': No port selected by the user.".repeat(2),
  ],
  ['any serial', 'serial', NO_CLICK],
  ['payment', 'payment', /^AbortError: /],
] as const satisfies [string, ForPerson, string | RegExp][])
  test(`only a person: ${want}`, LIMIT, async () => {
    const name = here.name();
    const page = await open(name);
    await go(page, want);
    const [fact] = await here.fact(page, 'only a person');
    assert.deepEqual({ asks: fact!.asks, waits: fact!.waits }, { asks, waits: undefined });
    const [of, how, same] = (await got(name)) as [string, string, boolean];
    assert.equal(of, want);
    if (typeof error === 'string') assert.equal(how, error);
    else assert.match(how, error);
    assert.ok(same, "the page's own options are as they were");
    await goesOn(page, name);
    await page.close();
  });

test('only a person: the screen, without anything to refuse', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  await go(page, 'any screen');
  const [fact] = await here.fact(page, 'only a person');
  assert.deepEqual({ asks: fact!.asks, waits: fact!.waits }, { asks: 'screen', waits: true });
  // the window takes all clicks
  await page.reload();
  await page.locator('#count').click();
  assert.equal(await page.locator('#count').textContent(), '1');
  await page.close();
});

test('a page with much in memory, loaded again', LIMIT, async () => {
  const name = here.name();
  const page = await open(name, '&heavy');
  await page.reload();
  await go(page, 'screen');
  assert.deepEqual(await asked(page), ['screen']);
  assert.deepEqual(await got(name), ['screen', NO_SCREEN, true]);
  // This one comes a moment after the first click.
  await until('it is told no', async () => {
    await go(page, 'serial');
    return here.factsOf(here.tabOf(page)).length > 1;
  });
  await page.close();
});

test('a passkey that the browser offers beside a field is the page’s own affair', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  await go(page, 'beside a field');
  // By then a no to the first would have been told. The browser takes one call at a time, also by hand.
  await go(page, 'passkey');
  assert.deepEqual(await asked(page), ['passkey']);
  assert.deepEqual(await got(name), ['passkey', 'OperationError: A request is already pending.', true]);
  assert.equal(here.site.of(name, 'got').length, 1, 'the first still waits');
  await page.close();
});

// While a frame of another extension is in the page, such as a password manager's, the browser refuses the debugger.
test('a password manager puts its frame into the page as it begins', LIMIT, async () => {
  for (let round = 0; round < 5; round++) {
    const page = await open(here.name(), '&frame&late');
    // For its frame the browser ends the connection. What a page asks for between that and the next one is not held, so
    // this clicks after it.
    const tab = here.tabOf(page);
    await until('the frame is there', () => here.agent.events.some((event) => event.on === 'cut' && event.tab === tab));
    await go(page, 'passkey');
    assert.deepEqual(await asked(page), ['passkey']);
    await page.close();
  }
});

test('a click right after such a frame has come, on a slow computer', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  const [first, second] = await Promise.all(
    ['#count', '#passkey'].map(async (button) => (await page.locator(button).boundingBox())!),
  );
  await page.evaluate(() => {
    const password = Object.assign(document.createElement('input'), { type: 'password', hidden: true });
    document.getElementById('count')!.addEventListener('click', () => {
      document.body.append(password);
      password.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      // The frame is there, and the connection gone, before the page has done with the click.
      for (const end = Date.now() + 300; Date.now() < end;);
    });
  });
  await here.inExtension(`(() => {
    const { sendCommand } = chrome.debugger;
    globalThis.sendAtOnce = sendCommand;
    chrome.debugger.sendCommand = async (at, method, params) => {
      // the one of the extension itself (stops.ts)
      if (params?.source?.includes('sourceURL=_')) await new Promise((next) => setTimeout(next, 500));
      return sendCommand.call(chrome.debugger, at, method, params);
    };
  })()`);
  try {
    // Nothing is asked of the page between the two.
    await page.mouse.click(first!.x + 5, first!.y + 5);
    await page.mouse.click(second!.x + 5, second!.y + 5);
    assert.deepEqual(await asked(page), ['passkey']);
    assert.deepEqual(await got(name), ['passkey', NOT_ALLOWED, true]);
  } finally {
    await here.inExtension('void (chrome.debugger.sendCommand = sendAtOnce)');
  }
  await page.close();
});

for (const [during, ms] of [
  ['Runtime.getProperties', 120],
  ['Debugger.setBreakpointOnFunctionCall', 120],
  ['Debugger.resume', 120],
  // Longer than the page can be held.
  ['Debugger.resume', 1_500],
] as const)
  test(`the browser refuses all commands for ${ms} ms, from ${during} on`, LIMIT, async () => {
    const isCut = ms > 1_000;
    const name = here.name();
    const from = JSON.stringify(during);
    await here.inExtension(`(() => {
      const { sendCommand } = chrome.debugger;
      let until = 0;
      chrome.debugger.sendCommand = async (at, method, params) => {
        if (method === ${from} && !until) until = Date.now() + ${ms};
        if (Date.now() < until) throw new Error('Cannot access a chrome-extension:// URL of different extension');
        if (until) chrome.debugger.sendCommand = sendCommand;
        return sendCommand.call(chrome.debugger, at, method, params);
      };
    })()`);
    const page = await open(name);
    const want = isCut ? 'screen' : 'passkey';
    await go(page, want);
    assert.deepEqual(await asked(page), [want]);
    assert.deepEqual(await got(name), [want, isCut ? NO_SCREEN : NOT_ALLOWED, true]);
    await page.close();
  });

test('a page after one with many frames asks as it loads', LIMIT, async () => {
  const name = here.name();
  const page = await open(name, '&frames=10');
  await page.goto(secure(`windows/wants.html?page=${name}${AT_ONCE}`));
  assert.deepEqual(await asked(page), ['passkey']);
  await page.close();
});

test('the frames come when the page has its first stops', LIMIT, async () => {
  const page = await open(here.name(), '&frames=10&barred&late');
  // Not asked in the page: that could count as using it.
  const loaded = () => page.frames().filter((frame) => frame.url().endsWith('/form.html'));
  await until('all frames are there', () => loaded().length === 10);
  // The page got this stop first. These frames may ask for nothing, so none of them brings it back.
  await go(page, 'passkey');
  assert.deepEqual(await asked(page), ['passkey']);
  await page.close();
});

test('a page with many frames: it is used at once, and then a frame asks that came later', LIMIT, async () => {
  const name = here.name();
  const page = await open(name, '&frames=10');
  const add = (id: string): Promise<unknown> =>
    page.evaluate(
      ([id, src]) =>
        new Promise((loaded) => {
          const frame = Object.assign(document.createElement('iframe'), { id, src, onload: loaded });
          document.body.append(frame);
        }),
      [id, secure(`windows/wants.html?page=${name}-${id}`)] as const,
    );
  await go(page, 'passkey');
  assert.deepEqual(await asked(page), ['passkey']);
  // All stops are there, and it still has to be reached by them.
  for (const [count, id] of ['one', 'two'].entries()) {
    await add(id);
    await go(page.frameLocator(`#${id}`), 'passkey');
    assert.deepEqual(await asked(page, count + 2), Array(count + 2).fill('passkey'));
  }
  await page.close();
});

test('back to a page from before', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  await page.goto(secure('form.html'));
  await page.goBack();
  await go(page, 'passkey');
  assert.deepEqual(await asked(page), ['passkey']);
  await page.close();
});

test('the page cannot tell that a debugger is there', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  const { more } = await here.site.wait(name, 'held');
  assert.ok(Number(more) < 0.5, `its own debugger statement took ${String(more)} ms`);
  await page.close();
});

// Where and when it asks does not matter.
for (const [want, permission] of [
  ['location', 'location'],
  ['watch', 'location'],
  ['notifications', 'notifications'],
] as const)
  test(`it asks as it loads: ${want}`, permission === 'location' ? PLACE : LIMIT, async () => {
    const page = await open(here.name(), `&at-once=${want}`);
    assert.equal((await here.fact(page, 'permission'))[0]!.permission, permission);
    await page.close();
  });

test('it asks as it loads, twice in the same process', LIMIT, async () => {
  const name = here.name();
  const page = await open(name, AT_ONCE);
  assert.deepEqual(await asked(page), ['passkey']);
  assert.deepEqual(await got(name), ['passkey', NOT_ALLOWED, true]);
  await page.reload();
  assert.deepEqual(await asked(page, 2), ['passkey', 'passkey']);
  await page.close();
});

test('a script acts in the first moment of a page', LIMIT, async () => {
  const page = await here.agent.open(secure('form.html'));
  for (let count = 1; count <= 5; count++) {
    await page.goto(secure(`form.html?${count}`), { waitUntil: 'commit' });
    const ask = (): Promise<unknown> =>
      navigator.credentials.get({ publicKey: { challenge: new Uint8Array(16) } }).catch((error: Error) => error.name);
    assert.equal(await page.evaluate(ask), 'NotAllowedError');
    await here.fact(page, 'only a person', count);
  }
  await page.close();
});

// Touched: the page uses the frame while it is still empty, and the browser then keeps its window for the document that comes.
for (const [host, touched] of [
  ['localhost', false],
  ['localhost', true],
  ['127.0.0.1', false],
] as const)
  test(`a frame asks, at ${host}${touched ? ', touched' : ''}`, LIMIT, async () => {
    const name = here.name();
    const page = await here.agent.open(secure('form.html'));
    const src = secure(`windows/wants.html?page=${name}`, host);
    await page.evaluate(
      ([src, touched]) => {
        const frame = Object.assign(document.createElement('iframe'), { allow: 'usb', src });
        document.body.append(frame);
        if (touched) Object.assign(frame.contentWindow!, { kept: true });
      },
      [src, touched] as const,
    );
    await go(page.frameLocator('iframe'), 'usb');
    assert.deepEqual(await asked(page), ['usb']);
    assert.deepEqual(await got(name), ['usb', NO_DEVICE, true]);
    await page.close();
  });

test('a frame asks, whose text is in the page around it', LIMIT, async () => {
  const page = await here.agent.open(secure('form.html'));
  await page.evaluate(() => {
    const srcdoc = `<button onclick="navigator.usb.requestDevice({ filters: [] }).catch(({ message }) => (textContent = message))">Go</button>`;
    document.body.append(Object.assign(document.createElement('iframe'), { srcdoc }));
  });
  const button = page.frameLocator('iframe').locator('button');
  await button.click();
  assert.deepEqual(await asked(page), ['usb']);
  assert.match(String(await button.textContent()), /: No device selected\.$/);
  await page.close();
});

test('a frame that stands still does not keep the page from being used', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  const frame = here.name();
  await page.evaluate(
    (src) => document.body.append(Object.assign(document.createElement('iframe'), { src })),
    secure(`windows/busy.html?page=${frame}`, '127.0.0.1'),
  );
  await here.site.wait(frame, 'busy');
  const before = Date.now();
  await goesOn(page, name);
  assert.ok(Date.now() - before < SOON_MS, `it took ${Date.now() - before} ms`);
  await page.close();
});

test('a window that the page opens asks at once', LIMIT, async () => {
  const name = here.name();
  const page = await here.agent.open(secure('form.html'));
  const coming = page.waitForEvent('popup');
  await page.evaluate((url) => void window.open(url), secure(`windows/wants.html?far&page=${name}${AT_ONCE}`));
  const popup = await coming;
  assert.deepEqual(await asked(popup), ['passkey']);
  assert.deepEqual(await got(name), ['passkey', NOT_ALLOWED, true]);
  await popup.close();
  await page.close();
});

test('the page calls the function of a frame', LIMIT, async () => {
  const page = await here.agent.open(secure('form.html'));
  await page.evaluate(async (src) => {
    const frame = Object.assign(document.createElement('iframe'), { src });
    document.body.append(frame);
    await new Promise((loaded) => (frame.onload = loaded));
  }, secure('form.html'));
  // At once: what a script does waits until the frame is ready for it.
  const error = await page.evaluate(async () => {
    const { credentials } = frames[0]!.navigator;
    const ask = (): Promise<unknown> =>
      credentials.get({ publicKey: { challenge: new Uint8Array(16) } }).catch((error: Error) => error.name);
    return [await ask(), await ask()];
  });
  assert.deepEqual(error, ['NotAllowedError', 'NotAllowedError']);
  assert.deepEqual(await asked(page, 2), ['passkey', 'passkey']);
  await page.close();
});

test('a tab of the person asks, while a script uses it and after that', LIMIT, async () => {
  const { browser } = here.agent;
  const name = here.name();
  const tab = await here.persons('form.html');
  const url = JSON.stringify(secure(`windows/wants.html?page=${name}`));
  // in front, because on a Mac Chrome says no by itself to a page behind
  await here.inExtension(`chrome.tabs.update(${tab}, { active: true, url: ${url} })`);
  await here.site.wait(name, 'ready');
  const page = await browser.connect(tab, 'person');
  await go(page, 'passkey');
  assert.deepEqual(await asked(page), ['passkey']);
  assert.deepEqual(await got(name), ['passkey', NOT_ALLOWED, true]);
  await browser.letGo(tab);
  // Now the browser asks the person, as if there were no tabctl. That they see it is in left.test.ts.
  const outside = await here.agent.test.outside.session(({ url }) => url.includes(name));
  await outside.run(`void want('passkey'); setTimeout(() => say('later'), 300)`);
  await here.site.wait(name, 'later');
  assert.equal(here.site.of(name, 'got').length, 1, 'it waits');
  outside.close();
  await browser.close(tab);
});
