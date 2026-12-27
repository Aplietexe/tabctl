// All tabs of a window in Vivaldi share one keyboard. On a busy computer it went to another tab between the press that
// brings it to the right one and the text: about one text in a thousand was then in the page of another agent. What moves
// it there is not known. Here somebody else does so all the time.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Frame, Locator, Page } from 'playwright-core';
import { Channel } from '../../../src/program/channel.ts';
import type { Op, Ops } from '../../../src/shared/channel.ts';
import { type Session, until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import { LIMIT, oneWorld, VIVALDI } from './start.ts';

const here = oneWorld();

/** What happens before the next key with this name goes down, this text goes out, or a page is asked how many it has heard. */
const COUNTS = 'globalThis.tabctlKeys?.(0, true)';
const before = new Map<unknown, () => Promise<unknown>>();
const send = Reflect.get(Channel.prototype, 'ask');
Channel.prototype.ask = async function <O extends Op>(
  this: Channel,
  op: O,
  give: Ops[O]['give'],
): Promise<Ops[O]['get']> {
  const { type, key, text, expression } = op === 'cdp' && 'params' in give ? give.params : {};
  const what = type === 'keyDown' ? key : (expression ?? text);
  const first = before.get(what);
  if (first) {
    before.delete(what);
    await first();
  }
  return send.call(this, op, give) as Promise<Ops[O]['get']>;
};

/** Everything of a keyboard that a page can hear. */
const HEARS = `heard = []; for (const type of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'change'])
  addEventListener(type, (event) => heard.push(type + ' ' + (event.key ?? event.data)), true)`;
const heard = (page: Page): Promise<unknown> => page.evaluate('heard');
const nameIn = (page: Page): Promise<string> => page.locator('#name').inputValue();

/** Where messages are late it would be gone before every key. */
const PAUSE = IS_SLOW ? 40 : 1;

/** Two pages of agents, and the keyboard goes to the second one while `work` types in the first. */
async function whileItGoesAway(
  file: string,
  work: (page: Page, other: Page) => Promise<void>,
  isClicked = true,
): Promise<void> {
  const names = [here.name(), here.name()];
  const [page, other] = (await Promise.all(
    names.map((name) => here.agent.open(here.site.url(`${file}?page=${name}`))),
  )) as [Page, Page];
  if (isClicked) await other.locator('#name').click();
  await Promise.all([page, other].map((one) => one.evaluate(HEARS)));
  // A person's press ends that a page hears nothing. One that the page makes up does not.
  await other.evaluate(`void setInterval(() => document.dispatchEvent(new MouseEvent('mousedown')), 10)`);
  const thief = await here.agent.test.outside.session(({ url }) => url.endsWith(`page=${names[1]}`), true);
  let on = true;
  const stealing = (async () => {
    for (; on; await sleep((5 + Math.random() * 40) * PAUSE)) await steals(thief);
  })();
  try {
    await work(page, other);
  } finally {
    on = false;
    await stealing;
    thief.close();
  }
  assert.deepEqual([await nameIn(other), await heard(other)], ['', []]);
  await Promise.all([page.close(), other.close()]);
}

/** Brings the keyboard to this tab, as Vivaldi now and then does by itself. */
const steals = async (thief: Session): Promise<void> => {
  for (const type of ['mousePressed', 'mouseReleased'])
    await thief.send('Input.dispatchMouseEvent', { type, x: -50, y: -50, button: 'none', clickCount: 0 });
};

const ONLY = { skip: !VIVALDI && 'in Chrome each tab has a keyboard of its own', ...LIMIT };
/** The Windows for tests runs inside a virtual machine, where a key takes most of a second while somebody takes the keyboard. */
const LESS = IS_SLOW ? 5 : process.platform === 'win32' ? 3 : 1;

test('a text is in the page of its agent, once, also when the keyboard goes away before it', ONLY, () =>
  whileItGoesAway('plain.html', async (page) => {
    for (let round = 0; round < 150 / LESS; round++) {
      await page.locator('#name').fill(`text ${round}`);
      assert.equal(await nameIn(page), `text ${round}`);
    }
    const texts = ((await heard(page)) as string[]).filter((one) => one.startsWith('beforeinput'));
    assert.deepEqual(
      texts,
      texts.map((_, round) => `beforeinput text ${round}`),
    );
    assert.equal(texts.length, 150 / LESS);
  }),
);

test('the same with a page that nobody has clicked, which has put the focus into its field itself', ONLY, () =>
  whileItGoesAway(
    'form.html',
    async (page) => {
      for (let round = 0; round < 40 / LESS; round++) await page.locator('#name').fill(`text ${round}`);
    },
    false,
  ),
);

// Elements with a name of their own can have a part that is closed to scripts. This one has none, and takes its text itself.
test('the same in an element with a name of its own, and where the page makes up that it gets the focus', ONLY, () =>
  whileItGoesAway('plain.html', async (page) => {
    await page.evaluate(`document.body.innerHTML = '<text-editor id="name" contenteditable>Name</text-editor>'`);
    for (let round = 0; round < 40 / LESS; round++) {
      if (round === 20) await page.evaluate(`void setInterval(() => dispatchEvent(new FocusEvent('focus')))`);
      await page.locator('#name').fill(`text ${round}`);
      assert.equal(await page.locator('#name').textContent(), `text ${round}`);
    }
  }),
);

// As the browser does by itself when another extension puts a frame into the page. Password managers do so.
test('the same after the tabs were let go and connected again, also when the other has a new page', ONLY, () =>
  whileItGoesAway('plain.html', async (page, other) => {
    const { browser, test: machine } = here.agent;
    for (const isNew of [false, true]) {
      for (const tab of [page, other].map((one) => browser.tabOf(one)!)) await browser.letGo(tab);
      if (isNew) {
        const outside = await machine.outside.session(({ url }) => url === other.url());
        // Nobody was connected to it, so nobody could tell it to be deaf.
        assert.deepEqual(await outside.run(`[document.querySelector('#name').value, heard]`), ['', []]);
        await outside.run('isOld = true; location.reload()');
        const isThere = "typeof isOld === 'undefined' && document.readyState === 'complete'";
        await until('the new page', () => outside.run(isThere));
        outside.close();
        await other.locator('#name').click();
        await other.evaluate(HEARS);
      }
      for (let round = 0; round < 60 / LESS; round++) {
        await page.locator('#name').fill(`text ${round}`);
        assert.equal(await nameIn(page), `text ${round}`);
      }
    }
  }),
);

// With the press a page hears again by itself. It was told to be deaf less than a second before.
test('the same right after the other one was clicked', ONLY, () =>
  whileItGoesAway('plain.html', async (page, other) => {
    for (let round = 0; round < 30 / LESS; round++) {
      await page.locator('#name').fill(`before ${round}`);
      await other.locator('#name').click();
      await page.locator('#name').fill(`text ${round}`);
      assert.equal(await nameIn(page), `text ${round}`);
    }
  }),
);

test('keys too, each once and in their order', ONLY, () =>
  whileItGoesAway('form.html', async (page) => {
    const typed = 'What-an-agent-types-key-by-key-IS-all-there.';
    await page.locator('#name').pressSequentially(typed);
    for (let left = 5; left > 0; left--) await page.keyboard.press('Backspace');
    assert.equal(await nameIn(page), typed.slice(0, -5));
    const keys = ((await heard(page)) as string[]).filter((one) => /^key(down|up) /.test(one) && !/Shift/.test(one));
    const wanted = [...typed.split(''), ...Array.from({ length: 5 }, () => 'Backspace')];
    assert.deepEqual(
      keys,
      wanted.flatMap((key) => [`keydown ${key}`, `keyup ${key}`]),
    );
  }),
);

// Two keys go out for it. The page can hear the first one and not the second. Of a frame only that frame knows what it hears.
for (const [where, isIn] of [
  ['in two pages', {}],
  ['in a page and in a frame of another site', { theirs: true }],
  ['in a frame of another site and in a page', { ours: true }],
] as readonly (readonly [string, { readonly ours?: true; readonly theirs?: true }])[])
  test(`the keyboard goes away between Shift and a capital letter, ${where}: it is there, once`, ONLY, async () => {
    const names = [here.name(), here.name()] as const;
    const [page, other] = (await Promise.all(
      names.map((name) => here.agent.open(here.site.url(`observe.html?page=${name}`))),
    )) as [Page, Page];
    const fieldOf = (page: Page, isInFrame = false): Locator =>
      isInFrame ? page.frameLocator('#frame').locator('#text') : page.locator('#text');
    const [mine, theirs] = [fieldOf(page, isIn.ours), fieldOf(other, isIn.theirs)];
    // Vivaldi gives it back to one that had it before.
    await theirs.click();
    await mine.click();
    const session = (end: string): Promise<Session> =>
      here.agent.test.outside.session(({ url }) => url.endsWith(`page=${end}`));
    const [typedIn, hearsIt, thief] = await Promise.all([
      session(isIn.ours ? `${names[0]}-frame` : names[0]),
      session(isIn.theirs ? `${names[1]}-frame` : names[1]),
      session(names[1]),
    ]);
    for (const side of [typedIn, hearsIt]) await side.run(HEARS);
    let isGone = false;
    before.set('S', async () => {
      await until('Shift is there', () => typedIn.run(`heard.at(-1) === 'keydown Shift'`));
      await steals(thief);
      isGone = true;
    });
    await mine.pressSequentially('IS all');
    assert.ok(isGone);
    assert.deepEqual([await mine.inputValue(), await theirs.inputValue()], ['IS all', '']);
    assert.deepEqual(await hearsIt.run('heard'), []);
    // Nobody can press it while it is down.
    const shifts = ((await typedIn.run('heard')) as string[]).filter((one) => one.endsWith('Shift'));
    assert.deepEqual(shifts, ['keydown Shift', 'keyup Shift', 'keydown Shift', 'keyup Shift']);
    for (const side of [typedIn, hearsIt, thief]) side.close();
    await Promise.all([page.close(), other.close()]);
  });

test('a page is busy after its click and another tab types meanwhile: each has its own text', ONLY, async () => {
  const [page, other] = (await Promise.all(
    [1, 2].map(() => here.agent.open(here.site.url(`form.html?page=${here.name()}`))),
  )) as [Page, Page];
  await other.locator('#name').click();
  await page.locator('#password').click();
  const outside = await here.agent.test.outside.session(({ url }) => url === page.url());
  const began = Promise.withResolvers<void>();
  let busy: Promise<unknown> | undefined;
  before.set(COUNTS, async () => {
    busy = outside.run('for (const end = performance.now() + 2000; performance.now() < end; );');
    await sleep(20);
    began.resolve();
  });
  const typing = page.keyboard.insertText('first');
  await began.promise;
  await other.keyboard.insertText('second');
  await Promise.all([typing, busy]);
  outside.close();
  assert.deepEqual(
    [await page.locator('#password').inputValue(), await nameIn(other), await nameIn(page)],
    ['first', 'second', ''],
  );
  await Promise.all([page.close(), other.close()]);
});

test('a page is stuck for longer than it shall be deaf: a key that waited there is not heard then', ONLY, async () => {
  const [page, other] = (await Promise.all(
    [1, 2].map(() => here.agent.open(here.site.url(`form.html?page=${here.name()}`))),
  )) as [Page, Page];
  for (const one of [other, page]) await one.locator('#name').click();
  await other.evaluate(HEARS);
  const [thief, stuck] = await Promise.all(
    [1, 2].map(() => here.agent.test.outside.session(({ url }) => url === other.url())),
  );
  let works: Promise<unknown> | undefined;
  before.set('x', async () => {
    await steals(thief!);
    works = stuck!.run('for (const end = performance.now() + 2300; performance.now() < end; );');
    await sleep(50);
  });
  await page.keyboard.press('x');
  await works;
  assert.deepEqual([await nameIn(page), await heard(other)], ['x', []]);
  for (const side of [thief!, stuck!]) side.close();
  await Promise.all([page.close(), other.close()]);
});

test('a text is on its way for longer than the others are deaf: it is in no page but its own', ONLY, async () => {
  const [page, other] = (await Promise.all(
    [1, 2].map(() => here.agent.open(here.site.url(`form.html?page=${here.name()}`))),
  )) as [Page, Page];
  for (const one of [other, page]) await one.locator('#name').click();
  await other.evaluate(HEARS);
  const thief = await here.agent.test.outside.session(({ url }) => url === other.url());
  const late = await here.agent.test.host.when(
    { to: 'extension', method: 'Input.insertText' },
    { does: 'delay', ms: 2_500, times: 1 },
  );
  const typing = page.keyboard.insertText('text');
  await late.caught;
  await steals(thief);
  await typing;
  assert.deepEqual([await nameIn(page), await nameIn(other), await heard(other)], ['text', '', []]);
  late.release();
  thief.close();
  await Promise.all([page.close(), other.close()]);
});

test('a page is stuck for longer than it shall be deaf: a text that waited there is not heard then', ONLY, async () => {
  const [page, other] = (await Promise.all(
    [1, 2].map(() => here.agent.open(here.site.url(`form.html?page=${here.name()}`))),
  )) as [Page, Page];
  for (const one of [other, page]) await one.locator('#name').click();
  await other.evaluate(HEARS);
  const [thief, stuck] = await Promise.all(
    [1, 2].map(() => here.agent.test.outside.session(({ url }) => url === other.url())),
  );
  let works: Promise<unknown> | undefined;
  before.set('text', async () => {
    await steals(thief!);
    works = stuck!.run('for (const end = performance.now() + 2300; performance.now() < end; );');
    await sleep(50);
  });
  await page.keyboard.insertText('text');
  await works;
  assert.deepEqual([await nameIn(page), await nameIn(other), await heard(other)], ['text', '', []]);
  for (const side of [thief!, stuck!]) side.close();
  await Promise.all([page.close(), other.close()]);
});

test('a page that was made deaf hears again after its connection was cut', ONLY, async () => {
  const { browser } = here.agent;
  const [page, other] = (await Promise.all(
    [1, 2].map(() => here.agent.open(here.site.url(`form.html?page=${here.name()}`))),
  )) as [Page, Page];
  await other.locator('#name').click();
  await page.locator('#name').click();
  let typed = '';
  for (const letter of 'abcde') {
    await other.keyboard.press(letter);
    await browser.letGo(browser.tabOf(page)!);
    await page.keyboard.press(letter);
    typed += letter;
    assert.deepEqual([await nameIn(page), await nameIn(other)], [typed, typed]);
  }
  await Promise.all([page.close(), other.close()]);
});

const observes = async (count: 1 | 2): Promise<Page[]> =>
  Promise.all(Array.from({ length: count }, () => here.agent.open(here.site.url(`observe.html?page=${here.name()}`))));
const inFrame = (page: Page): Locator => page.frameLocator('#frame').locator('#text');
const inPage = (page: Page): Locator => page.locator('#text');

// As a card number does that is complete. Its frame can be of the one who takes the money.
for (const [whose, isTheirs] of [
  ['of the same site', false],
  ['of another site', true],
] as const)
  test(`the focus goes on when a key comes, into a frame ${whose} and back: it is typed once`, ONLY, async () => {
    for (const isInto of [true, false])
      for (const via of ['insertText', 'press'] as const) {
        const [page] = (await observes(1)) as [Page];
        if (!isTheirs) await page.evaluate(`frame.srcdoc = '<input id=text>'`);
        const there = await until('the frame', () =>
          page.frames().find((one) => one.parentFrame() && (isTheirs || one.url() === 'about:srcdoc')),
        );
        const [first, next] = isInto ? [page.mainFrame(), there] : [there, page.mainFrame()];
        await next.locator('#text').click();
        await page.keyboard.insertText('a');
        // A page or a frame that gets the focus does not know which of its fields had it.
        await page.evaluate(`addEventListener('message', () => document.getElementById('text').focus())`);
        await there.evaluate(`addEventListener('focus', () => document.getElementById('text').focus())`);
        const goesOn = isTheirs ? `parent.postMessage('next', '*')` : `parent.document.getElementById('text').focus()`;
        await first.evaluate(`(() => {
          const text = document.getElementById('text');
          text.focus();
          text.oninput = () => ${isInto ? 'frame.contentWindow.focus()' : goesOn};
        })()`);
        await page.keyboard[via]('b');
        const both = [first, next].map((one) => one.locator('#text').inputValue());
        assert.deepEqual(await Promise.all(both), ['b', 'a'], `${isInto ? 'into it' : 'back'}, ${via}`);
        await page.close();
      }
  });

/** A frame of the same site in `around`. */
const framed = async (around: Frame): Promise<Frame> => {
  const before = around.childFrames();
  await around.evaluate(`document.body.insertAdjacentHTML('beforeend', '<iframe srcdoc="<input id=text>"></iframe>')`);
  const isNew = (one: Frame): boolean => one.url() === 'about:srcdoc' && !before.includes(one);
  return until('its frame', () => around.childFrames().find(isNew));
};

test(
  'a key brings the focus into the frame beside, and what comes of it brings it back: it is typed once',
  ONLY,
  async () => {
    const [page] = (await observes(1)) as [Page];
    const [one, two] = [await framed(page.mainFrame()), await framed(page.mainFrame())];
    await one.locator('#text').focus();
    await page.evaluate(`{
    const [one, two] = [frames[1], frames[2]].map((frame) => frame.document.getElementById('text'));
    one.onkeydown = ({ key }) => void (key === 'Shift' && two.focus());
    two.oninput = () => one.focus();
  }`);
    await page.keyboard.down('X');
    const all = [one, two].map((frame) => frame.locator('#text').inputValue());
    assert.deepEqual(await Promise.all(all), ['', 'X']);
    await page.close();
  },
);

for (const [which, given] of [
  ['', {}],
  [', in an element that can have the focus itself', { tabIndex: 0 }],
] as const)
  test(`a frame in a part that is closed to scripts gets each key once${which}`, ONLY, async () => {
    const [page] = (await observes(1)) as [Page];
    await page.evaluate((given) => {
      const frame = document.querySelector('iframe')!;
      const host = Object.assign(document.createElement('div'), given);
      host.style.cssText = 'position: absolute; left: 400px; top: 20px; width: 500px; height: 400px';
      document.body.append(host);
      host.attachShadow({ mode: 'closed' }).append(frame);
    }, given);
    const url = `${page.url().split('page=')[1]}-frame`;
    // It loads anew where it is put. The one that is gone is still in the list for a while, and answers nothing.
    const inside = await until('its frame', async () => {
      const one = await here.agent.test.outside.session((one) => one.url.endsWith(url)).catch(() => undefined);
      if ((await one?.run(`document.readyState === 'complete'`).catch(() => false)) === true) return one;
      one?.close();
      return undefined;
    });
    await page.mouse.click(500, 75);
    await page.keyboard.type('Two');
    assert.equal(await inside.run('text.value'), 'Two');
    inside.close();
    await page.close();
  });

test('a frame that was made deaf hears again when its agent is back, also in the page around it', ONLY, async () => {
  const [page, other] = (await observes(2)) as [Page, Page];
  const { browser } = here.agent;
  await inPage(page).evaluate((text) => {
    text.oninput = () => document.querySelector('iframe')?.contentWindow?.focus();
  });
  await inFrame(page).evaluate((text) => addEventListener('focus', () => text.focus()));
  for (const isCut of [false, true]) {
    await inFrame(page).fill('a');
    await inPage(other).fill('b');
    if (isCut) await browser.letGo(browser.tabOf(page)!);
    // The first letter brings the focus into the frame.
    await inPage(page).focus();
    await page.keyboard.type('cde');
    const all = [inPage(page), inFrame(page), inPage(other)].map((field) => field.inputValue());
    assert.deepEqual(await Promise.all(all), ['c', 'ade', 'b'], isCut ? 'over a new connection' : 'over the same one');
    await inPage(page).evaluate((text) => void ((text as HTMLInputElement).value = ''));
  }
  await Promise.all([page.close(), other.close()]);
});

// The focus was deep inside when others typed, so each document on the way there was made deaf.
test('a frame that was made deaf, because the focus was in a frame in it, hears its agent again', ONLY, async () => {
  const [page, other] = (await observes(2)) as [Page, Page];
  const middle = await framed(page.mainFrame());
  const deep = await framed(middle);
  await deep.locator('#text').click();
  await inPage(other).fill('b');
  await page.evaluate(`text.onkeydown = () => frames[1].document.getElementById('text').focus()`);
  await inPage(page).focus();
  // Shift brings the focus there.
  await page.keyboard.down('X');
  const all = [inPage(page), middle.locator('#text'), deep.locator('#text')].map((field) => field.inputValue());
  assert.deepEqual(await Promise.all(all), ['', 'X', '']);
  await Promise.all([page.close(), other.close()]);
});

test(
  'the frame that had the focus in the other page is busy, and the next one gets no text of ours',
  ONLY,
  async () => {
    const [page, other] = (await observes(2)) as [Page, Page];
    const next = await framed(other.mainFrame());
    await inFrame(other).click();
    const name = other.url().split('page=')[1];
    const { outside } = here.agent.test;
    const [thief, busy] = await Promise.all(
      ['', '-frame'].map((end) => outside.session(({ url }) => url.endsWith(`page=${name}${end}`))),
    );
    await inPage(page).click();
    const works = busy!.run('for (const end = performance.now() + 2500; performance.now() < end; );');
    await sleep(50);
    await page.keyboard.insertText('one, ');
    await next.locator('#text').focus();
    before.set('two', () => steals(thief!));
    await page.keyboard.insertText('two');
    assert.deepEqual([await inPage(page).inputValue(), await next.locator('#text').inputValue()], ['one, two', '']);
    await works;
    for (const side of [thief!, busy!]) side.close();
    await Promise.all([page.close(), other.close()]);
  },
);

// The browser makes a press of a touch, and can do so only when somebody else types already.
test('a page that was touched gets no key of another one', ONLY, async () => {
  const [page, other] = (await observes(2)) as [Page, Page];
  const thief = await here.agent.test.outside.session(({ url }) => url === other.url());
  const touch = await other.context().newCDPSession(other);
  await inPage(other).click();
  const { x, y, width, height } = (await inPage(other).boundingBox())!;
  const at = { x: x + width / 2, y: y + height / 2 };
  await inPage(page).click();
  for (let round = 0; round < 3; round++) {
    await page.keyboard.insertText('o');
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    before.set('x', async () => {
      await sleep(25);
      await steals(thief);
    });
    await page.keyboard.press('x');
  }
  assert.deepEqual([await inPage(page).inputValue(), await inPage(other).inputValue()], ['oxoxox', '']);
  thief.close();
  await Promise.all([page.close(), other.close()]);
});

test(
  'the keyboard goes to a frame deep inside the other page that has the focus since a moment: it hears nothing',
  ONLY,
  async () => {
    const [page, other] = (await observes(2)) as [Page, Page];
    await inPage(other).click();
    let deep = other.mainFrame();
    for (let i = 0; i < 5; i++) {
      await deep.evaluate(`document.body.innerHTML = '<iframe srcdoc="<input id=text>"></iframe>'`);
      const around = deep;
      deep = await until('its frame', () => around.childFrames().find((one) => one.url() === 'about:srcdoc'));
    }
    const thief = await here.agent.test.outside.session(({ url }) => url === other.url());
    await inPage(page).fill('before, ');
    await deep.locator('#text').focus();
    let isGone = false;
    before.set('text', async () => {
      await steals(thief);
      isGone = true;
    });
    // Where messages are late it can be told that the text was lost. It says so, and the text is nowhere.
    const isLost = await page.keyboard.insertText('text').then(
      () => false,
      (error: unknown) => {
        if (!IS_SLOW || !String(error).includes('Input.insertText')) throw error;
        return true;
      },
    );
    assert.ok(isGone || isLost);
    const mine = isLost ? 'before, ' : 'before, text';
    assert.deepEqual([await inPage(page).inputValue(), await deep.locator('#text').inputValue()], [mine, '']);
    thief.close();
    await Promise.all([page.close(), other.close()]);
  },
);

// As the last look of `login` at a page that is busy right then.
test(
  'whether Enter may go out takes long, and another page is clicked meanwhile: only its own gets it',
  ONLY,
  async () => {
    const { browser } = here.agent;
    const [page, other] = (await Promise.all(
      [1, 2].map(() => here.agent.open(here.site.url(`plain.html?page=${here.name()}`))),
    )) as [Page, Page];
    for (const one of [other, page]) {
      await one.locator('#name').click();
      await one.evaluate(HEARS);
    }
    const isAsked = Promise.withResolvers<void>();
    let asked = 0;
    const enter = browser.enter(browser.tabOf(page)!, async () => {
      isAsked.resolve();
      if (++asked === 1) await sleep(1_300);
      return true;
    });
    await isAsked.promise;
    await other.locator('#name').click();
    await enter;
    await until('it is there', async () => ((await heard(page)) as string[]).includes('keyup Enter'));
    const downs = ((await heard(page)) as string[]).filter((one) => one === 'keydown Enter');
    assert.deepEqual([downs, await heard(other)], [['keydown Enter'], []]);
    assert.ok(asked > 1);
    await Promise.all([page.close(), other.close()]);
  },
);

const FIELDS = `document.body.innerHTML = '<input id="number" type="number"><input id="mail" type="email">' +
  '<input id="secret" type="password"><input id="short" maxlength="3"><textarea id="long"></textarea>' +
  '<div id="rich" contenteditable></div><input id="fixed" readonly value="as it was"><button id="none">None</button>' +
  '<iframe id="frame" srcdoc="<input id=inside>"></iframe>'`;

test('every kind of field gets its text once, and what takes none is left alone', LIMIT, async () => {
  const page = await here.agent.open(here.site.url(`form.html?page=${here.name()}`));
  await page.evaluate(FIELDS);
  await page.evaluate(HEARS);
  const texts = { number: '12', mail: 'a@b.test', secret: 'pass', long: 'one\ntwo' };
  for (const [id, text] of Object.entries(texts)) {
    await page.locator(`#${id}`).fill(text);
    assert.equal(await page.locator(`#${id}`).inputValue(), text);
  }
  await page.locator('#short').focus();
  await page.keyboard.insertText('abcdef');
  assert.equal(await page.locator('#short').inputValue(), 'abc');
  await page.locator('#rich').fill('rich');
  assert.equal(await page.locator('#rich').innerText(), 'rich');
  await page.frameLocator('#frame').locator('#inside').fill('inside');
  assert.equal(await page.frameLocator('#frame').locator('#inside').inputValue(), 'inside');
  for (const id of ['fixed', 'none']) {
    await page.locator(`#${id}`).focus();
    await page.keyboard.insertText('nothing');
    await page.keyboard.press('x');
  }
  assert.equal(await page.locator('#fixed').inputValue(), 'as it was');
  const keys = ((await heard(page)) as string[]).filter((one) => one === 'keydown x');
  assert.equal(keys.length, 2);
  // `setContent` takes all listeners off the page, ours too.
  await page.setContent('<input id="new">');
  await page.locator('#new').fill('written');
  await page.locator('#new').press('End');
  await page.keyboard.type(' on');
  assert.equal(await page.locator('#new').inputValue(), 'written on');
  await page.close();
});
