// The person goes on working while agents use other tabs: real keys and clicks.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import type { Page } from 'playwright-core';
import { until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import { cornerOfFront, seen } from './observed.ts';
import { LIMIT, oneWorld, VIVALDI } from './start.ts';

const here = oneWorld('observe.html?page=hand');

/** No spaces: one that goes astray would press the button that the agent has just clicked. */
const TEXT = 'the-person-writes-on-while-somebody-else-types-elsewhere-';

/** The person clicks into the field in front. */
async function personClicks(): Promise<void> {
  const { hands } = here.agent.test.display;
  const { x, y } = await cornerOfFront(here, 'hand');
  const from = seen(here.site, 'hand').length;
  await hands.move(x + 140, y + 55);
  await hands.click();
  await until('the field has the click', () =>
    seen(here.site, 'hand')
      .slice(from)
      .some(({ type, on }) => type === 'click' && on === 'text'),
  );
}

const inFront = async (expression: string): Promise<unknown> => {
  const front = await here.agent.test.outside.session(({ url }) => url.includes('observe.html?page=hand'));
  try {
    return await front.run(expression);
  } finally {
    front.close();
  }
};

/** The person types all the while. Gives back how many keys did not arrive, and how often their page lost the focus. */
async function whileThePersonTypes(work: () => Promise<void>): Promise<{ lost: number; left: number }> {
  const { hands } = here.agent.test.display;
  await inFront("document.getElementById('text').value = ''");
  await personClicks();
  const from = seen(here.site, 'hand').length;
  let on = true;
  const typing = (async () => {
    let typed = '';
    for (; on; typed += TEXT) await hands.type(TEXT);
    return typed;
  })();
  try {
    await work();
  } finally {
    on = false;
  }
  const typed = await typing;
  // The last key of all says that the others have arrived, or never will.
  await hands.press('F9');
  await until('the last key has arrived', () => seen(here.site, 'hand').some(({ key }) => key === 'F9'));
  const arrived = String(await inFront("document.getElementById('text').value"));
  // What is there is what the person typed, with nothing in between.
  let at = 0;
  for (const letter of arrived) {
    at = typed.indexOf(letter, at) + 1;
    assert.ok(at > 0, `Not typed by the person: "${arrived}"`);
  }
  const left = seen(here.site, 'hand')
    .slice(from)
    .filter((event) => event.type === 'blur' && event.on === 'window');
  return { lost: typed.length - arrived.length, left: left.length };
}

test('the person types while an agent types and clicks in tabs of its own', LIMIT, async () => {
  const names = [here.name(), here.name()];
  // Vivaldi's window for agents comes over the person's for a moment when it is made.
  const pages = await Promise.all(names.map((name) => here.agent.open(here.site.url(`form.html?page=${name}`))));
  const person = await whileThePersonTypes(async () => {
    await Promise.all(
      pages.map(async (page, at) => {
        for (let round = 1; round <= 3; round++) {
          await page.locator('#name').click();
          await page.locator('#name').press('End');
          await page.keyboard.type(`r${round} `);
          await page.locator('#count').click();
        }
        await page.locator('#save').click();
        assert.deepEqual((await here.site.wait(names[at]!, 'saved')).more, { name: 'r1 r2 r3 ', gift: false });
        assert.equal(await page.locator('#count').textContent(), '3');
      }),
    );
  });
  assert.deepEqual(person, { lost: 0, left: 0 });
  for (const page of pages) await page.close();
});

test('the person types while an agent writes in another tab of theirs', LIMIT, async () => {
  const name = here.name();
  const tab = await here.persons(`form.html?page=${name}`);
  const person = await whileThePersonTypes(async () => {
    const page = await here.agent.browser.connect(tab, 'person');
    for (let round = 1; round <= 10; round++) await page.locator('#name').fill(`Text number ${round}`);
    await page.locator('#name').pressSequentially(', and more', { delay: 10 });
    await page.keyboard.type(' é!');
    await page.locator('#save').dispatchEvent('click');
  });
  assert.deepEqual((await here.site.wait(name, 'saved')).more, { name: 'Text number 10, and more é!', gift: false });
  assert.deepEqual(person, { lost: 0, left: 0 });
  await here.agent.browser.close(tab);
});

test('an agent that clicks in a tab of the person gives the keyboard back each time', LIMIT, async () => {
  const name = here.name();
  const tab = await here.persons(`form.html?page=${name}`);
  const CLICKS = 30;
  const { lost } = await whileThePersonTypes(async () => {
    const page = await here.agent.browser.connect(tab, 'person');
    for (let round = 0; round < CLICKS; round++) await page.locator('#count').click();
    assert.equal(await page.locator('#count').textContent(), String(CLICKS));
  });
  // Vivaldi has one keyboard for all tabs of a window, so a key that is pressed in this moment goes astray. Usually that
  // is one with every tenth click. If the keyboard stayed away until the browser has replied, it is one with every other.
  // On a slow Windows it was up to 11 of 30, and 7 to 14 that way: there this only sees a keyboard that stays away.
  const most = process.platform === 'win32' ? CLICKS / 2 : CLICKS / 3;
  if (!VIVALDI || !IS_SLOW) assert.ok(lost <= (VIVALDI ? most : 0), `${lost} keys were lost`);
  await here.agent.browser.close(tab);
});

test("a page of an agent opens a window of its own, and the person's keeps the keyboard", LIMIT, async () => {
  const { hands } = here.agent.test.display;
  const page = await here.agent.open(here.site.url('still.html'));
  await inFront("document.getElementById('text').value = ''");
  await personClicks();
  const persons = await hands.front();
  const name = here.name();
  const url = here.site.url(`still.html?page=${name}`);
  // The system gives a new window the keyboard twice. On a busy computer the second time comes this late.
  await here.inExtension(`{
    const { onCreated, onFocusChanged } = chrome.windows;
    globalThis.cameAgain = false;
    onCreated.addListener(function once({ id }) {
      onCreated.removeListener(once);
      const isAgain = (window) => { globalThis.cameAgain ||= window === id; };
      setTimeout(async () => {
        onFocusChanged.addListener(isAgain);
        const window = await chrome.windows.update(id, { focused: true });
        if (window.focused) isAgain(window.id);
      }, 1_000);
      setTimeout(() => onFocusChanged.removeListener(isAgain), 5_000);
    });
  }`);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(`void window.open(${JSON.stringify(url)}, '', 'width=500,height=400')`),
  ]);
  await popup.locator('#save').click();
  await here.site.wait(name, 'clicked');
  await until('it has the keyboard once more', () => here.inExtension('globalThis.cameAgain'));
  await until("the person's window is in front", async () => (await hands.front()) === persons);
  await hands.type('mine');
  await until('the keys arrive', async () => (await inFront("document.getElementById('text').value")) === 'mine');
  await popup.close();
  await page.close();
});

const SMALL_WINDOWS: Readonly<Record<string, (page: Page) => Promise<void>>> = {
  'a right click': (page) => page.locator('#tip').click({ button: 'right' }),
  'a list': (page) => page.locator('#list').click(),
  'a list, with keys': async (page) => {
    await page.locator('#list').focus();
    await page.keyboard.press('Space');
    await page.keyboard.press('Alt+ArrowDown');
  },
  'a colour': (page) => page.locator('#colour').click(),
  'a date': async (page) => {
    const { width = 0, height = 0 } = (await page.locator('#date').boundingBox()) ?? {};
    await page.locator('#date').click({ position: { x: width - 12, y: height / 2 } });
  },
  'a file': (page) => page.locator('#file').click(),
};
for (const [what, act] of Object.entries(SMALL_WINDOWS))
  test(`nothing opens over the person: ${what}, in a tab behind`, LIMIT, async () => {
    const { hands } = here.agent.test.display;
    const page = await here.agent.open(here.site.url(`shows.html?page=${here.name()}`));
    const screen = async (): Promise<unknown[]> => [await hands.windows(), await hands.front()];
    // The window of the check before can still be on its way out.
    let before = await screen();
    for (let same = 0; same < 5; same++) {
      await new Promise((next) => setTimeout(next, 100));
      const now = await screen();
      if (!isDeepStrictEqual(now, before)) [before, same] = [now, 0];
    }
    await act(page);
    // The browser opens such a window before it answers the next few questions.
    for (let look = 0; look < 6; look++) {
      await page.screenshot().catch((error: unknown) => {
        // A slow Vivaldi gives none now and then, and says so.
        if (!IS_SLOW || !String(error).includes('gives no picture')) throw error;
      });
      assert.deepEqual(await screen(), before);
    }
    await page.locator('#list').selectOption('two');
    assert.equal(await page.locator('#list').inputValue(), 'two');
    await page.close();
  });

test(
  "the person minimizes the agents' window: clicks still arrive, and a picture comes or says why not",
  LIMIT,
  async () => {
    const name = here.name();
    const page = await here.agent.open(here.site.url(`still.html?page=${name}`));
    // One that never drew before gets no click there.
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const window = `chrome.tabs.get(${String(here.agent.browser.tabOf(page))}).then(({ windowId }) => windowId)`;
    const make = (state: string) =>
      here.inExtension(`${window}.then((id) => chrome.windows.update(id, { state: '${state}', focused: false }))`);
    await make('minimized');
    await until('it is minimized', async () =>
      here.inExtension(`${window}.then((id) => chrome.windows.get(id)).then(({ state }) => state === 'minimized')`),
    );

    await page.locator('#save').click();
    await here.site.wait(name, 'clicked');
    // Left to itself, a page that is not drawn takes a move after a second or never.
    const from = performance.now();
    for (const y of [200, 210, 220, 230, 240]) await page.mouse.move(60, y);
    const took = performance.now() - from;
    if (!IS_SLOW) assert.ok(took < 2_000, `five moves took ${Math.round(took)} ms`);
    if (VIVALDI) {
      await assert.rejects(page.screenshot(), /window of this tab is minimized/);
      // It turns only if the page still draws now and then.
      const turned = await page.mouse.wheel(0, 50).then(() => 'turned', String);
      assert.match(turned, /^turned$|window of this tab is minimized/);
      if (turned === 'turned') await until('it has scrolled', async () => (await page.evaluate(() => scrollY)) === 50);
      await page.locator('#save').click();
      await until('the second click arrives', () => here.site.of(name, 'clicked').length === 2);
    } else assert.ok((await page.screenshot()).length > 1_000);

    const fresh = here.name();
    const opened = await here.agent.open(here.site.url(`still.html?page=${fresh}`));
    await opened.locator('#save').click();
    await here.site.wait(fresh, 'clicked');
    // After a few frames Vivaldi draws such a page once a second.
    for (const y of [50, 100]) {
      await opened.mouse.wheel(0, 50);
      await until('it has scrolled', async () => (await opened.evaluate(() => scrollY)) === y);
    }
    await opened.close();

    await make('normal');
    // Vivaldi on macOS gives it no size then.
    const bounds = '{ left: 100, top: 100, width: 700, height: 450 }';
    await here.inExtension(
      `${window}.then(async (id) => (await chrome.windows.get(id)).width || chrome.windows.update(id, ${bounds}))`,
    );
    // the page draws again soon after
    await until('there is a picture', () =>
      page.screenshot({ timeout: 5_000 }).then(
        () => true,
        () => false,
      ),
    );
    await page.close();
  },
);

test(
  "a window of the person's hides the agents' window: pages that load there can be used, and a picture comes or says why not",
  LIMIT,
  async (t) => {
    const before = await here.agent.open(here.site.url('still.html'));
    const tab = here.agent.browser.tabOf(before);
    const [agents, persons] = (await here.inExtension(
      `chrome.tabs.get(${String(tab)}).then(async ({ windowId }) => {
        const persons = (await chrome.windows.getAll({ windowTypes: ['normal'] })).find(({ id }) => id !== windowId).id;
        await chrome.windows.update(windowId, { state: 'normal', left: 100, top: 100, width: 700, height: 450 });
        await chrome.windows.update(persons, { state: 'maximized', focused: true });
        // On macOS a window that was maximized comes to the front when it no longer is, and that takes a while.
        for (let quiet = 0; quiet < 10; quiet++) {
          await new Promise((next) => setTimeout(next, 100));
          if ((await chrome.windows.get(persons)).focused) continue;
          await chrome.windows.update(persons, { focused: true });
          quiet = 0;
        }
        return [windowId, persons];
      })`,
    )) as number[];
    // Vivaldi tells no page of it, but those that are there stop drawing. In Chrome the agents' tabs draw on.
    const ours = await here.agent.test.outside.session(({ url }) => url.endsWith('/agents.html'));
    const shows = (): Promise<unknown> =>
      VIVALDI
        ? before.evaluate(async () => {
            const drawn = new Promise((done) => void requestAnimationFrame(() => done(true)));
            return Promise.race([drawn, new Promise((done) => void setTimeout(done, 300, false))]);
          })
        : ours.run("document.visibilityState === 'visible'");
    try {
      await until("the agents' window is covered", async () => !(await shows()));
    } catch (error) {
      if (!IS_SLOW) throw error;
      return t.skip('This Vivaldi goes on drawing a window that is covered');
    }

    const name = here.name();
    const page = await here.agent.open(here.site.url(`still.html?page=${name}`));
    await page.locator('#save').click();
    await here.site.wait(name, 'clicked');
    await page.mouse.wheel(0, 50);
    await until('it has scrolled', async () => (await page.evaluate(() => scrollY)) > 0);
    if (VIVALDI) await assert.rejects(page.screenshot(), /gives no picture of this page/);
    else {
      const picture = await page.screenshot();
      await page.evaluate(() => void (document.body.style.background = 'green'));
      assert.notDeepEqual(await page.screenshot(), picture, 'the picture shows the page');
    }
    await page.locator('#save').click();
    await until('the second click arrives', () => here.site.of(name, 'clicked').length === 2);

    await here.inExtension(
      `chrome.windows.update(${persons}, { state: 'normal' }).then(() =>
        chrome.windows.update(${persons}, { left: 0, top: 50, width: 600, height: 450 }))`,
    );
    await until("the agents' window shows", shows);
    assert.ok((await page.screenshot()).length > 1_000);
    assert.equal(await here.inExtension(`chrome.windows.get(${agents}).then(({ focused }) => focused)`), false);
    ours.close();
  },
);

/** Moves the tab into a window of the person and back, as tabctl does it with one whose page does not begin to draw. */
async function outAndBack(tab: number, other?: number): Promise<void> {
  const { windowId, index } = (await here.inExtension(`chrome.tabs.get(${tab})`)) as {
    windowId: number;
    index: number;
  };
  const others = `chrome.windows.getAll({ windowTypes: ['normal'] }).then((all) => all.find(({ id }) => id !== ${windowId}).id)`;
  const tabs = other === undefined ? tab : [other, tab];
  const move = (to: number, at: number) =>
    here.agent.browser.call('api', { name: 'tabs.move', args: [tabs, { windowId: to, index: at }] });
  await move(Number(await here.inExtension(others)), -1);
  await move(windowId, index);
}

for (const [what, first] of [
  ['after its tab was moved', 'move'],
  ['before', 'open'],
  ['before two tabs move together', 'pair'],
] as const)
  test(`a page opens a window right ${what}: the browser goes on`, LIMIT, async () => {
    const other = first === 'pair' ? await here.agent.open(here.site.url('still.html')) : undefined;
    for (let round = 0; round < 5; round++) {
      const page = await here.agent.open(here.site.url('still.html'));
      const tab = Number(here.agent.browser.tabOf(page));
      const opens = async (): Promise<Page> => {
        const popup = page.waitForEvent('popup');
        await page.evaluate(`void window.open(location.href, '', 'width=500,height=400')`);
        return popup;
      };
      if (first === 'move') await outAndBack(tab);
      const opened = opens();
      if (first !== 'move') await outAndBack(tab, other && Number(here.agent.browser.tabOf(other)));
      const popup = await opened;
      assert.equal(await popup.title(), 'Still');
      await popup.close();
      await page.close();
    }
    await other?.close();
  });
