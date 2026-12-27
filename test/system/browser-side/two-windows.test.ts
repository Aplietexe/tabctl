// The person goes from one of their windows to another while an agent opens tabs. A new tab can bring the agents' window
// to the front, or in Vivaldi the one of the person's in which it is made. Then the front goes back to where they are.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import { cornerOfFront, seen } from './observed.ts';
import { KIND, LIMIT, oneWorld } from './start.ts';

const here = oneWorld('observe.html?page=left');

const WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];

// A new tab brings its window to the front within half a second. A click within that looks the same, so only time tells. While
// Vivaldi's own interface stands still, nothing outside of it knows.
const IN_TIME = { skip: IS_SLOW && 'a slow browser brings a window to the front when the person does', ...LIMIT };
test('who goes to another window of theirs right after an agent opened a tab stays there', IN_TIME, async () => {
  const { agent, site } = here;
  const { hands } = agent.test.display;
  const right = JSON.stringify(site.url('observe.html?page=right'));
  // As a person has them: side by side, and none of them fills the screen.
  const [width = 0, height = 0] = (await here.inExtension(
    'chrome.system.display.getInfo().then(([{ workArea }]) => [workArea.width, workArea.height])',
  )) as number[];
  const [half, low] = [Math.floor(width / 2), Math.floor(height * 0.6)];
  const place = async (window: string, left: number): Promise<void> => {
    await here.inExtension(`${window}.then(({ id }) =>
        chrome.windows.update(id, { state: 'normal', focused: true }).then(() =>
          chrome.windows.update(id, { left: ${left}, top: 0, width: ${half}, height: ${low} })))`);
  };
  await place("chrome.windows.getAll({ windowTypes: ['normal'] }).then(([first]) => first)", 0);
  await place(`chrome.windows.create({ url: ${right} })`, half);
  await until('the page on the right is there', () => seen(site, 'right').some(({ type }) => type === 'ready'));
  const pages: Page[] = [];
  const open = async (): Promise<void> => void pages.push(await agent.open(site.url('still.html')));
  // With the first one Chrome shows its bar, and every page is lower from then on.
  await open();
  // The agents' window opens in front of the one that the person is not in.
  const agents = `chrome.tabs.get(${String(agent.browser.tabOf(pages[0]!))})`;
  await here.inExtension(
    `${agents}.then(({ windowId }) =>
        chrome.windows.update(windowId, { left: 0, top: ${low}, width: 500, height: ${height - low} }))`,
  );
  const corners = [await cornerOfFront(here, 'left'), await cornerOfFront(here, 'right')];

  const windows = ['left', 'right'].map((name, at) => ({ name, corner: corners[at]!, id: '', typed: '' }));
  for (const [at, word] of WORDS.entries()) {
    const window = windows[at % 2]!;
    const from = seen(site, window.name).length;
    // Behind the text, and never twice in the same place: that can be a double click, which marks a word.
    await hands.move(window.corner.x + 180 + 20 * (at % 3), window.corner.y + 55);
    await open();
    const heard = (what: string): boolean =>
      seen(site, window.name)
        .slice(from)
        .some(({ type, on }) => type === what && (what === 'focus' || on === 'text'));
    const before = await hands.front();
    // Nobody goes to a window, writes there and is gone again in less.
    const stays = new Promise((leaves) => setTimeout(leaves, 1_000));
    await hands.click();
    if (process.platform === 'darwin') {
      // A click on a window that is not in front only brings it there. The page hears nothing of that while the field for
      // the address has the focus.
      const isInFront = async (): Promise<boolean> => heard('focus') || (await hands.front()) !== before;
      await until('the window has the click', async () => heard('click') || (await isInFront()));
      if (!heard('click')) await hands.click();
    }
    await until('the field has the click', () => heard('click'));
    window.id ||= await hands.front();
    window.typed += word;
    await Promise.all([hands.type(word), open()]);
    assert.equal(await hands.front(), window.id, `after "${word}" the window on the ${window.name} is in front`);
    await stays;
  }
  assert.notEqual(windows[0]!.id, windows[1]!.id);
  for (const { name, typed } of windows) {
    const page = await agent.test.outside.session(({ type, url }) => type === 'page' && url.includes(`page=${name}`));
    // The keys go where the keyboard is, and those of the last word can still be on their way.
    let arrived: unknown;
    await until('the keys have arrived', async () => {
      arrived = await page.run("document.getElementById('text').value");
      return arrived === typed;
    }).catch(() => assert.equal(arrived, typed));
    page.close();
  }
  for (const page of pages) await page.close();
});

/**
 * The person has clicked in the browser. Before that Windows lets nothing of it come to the front. Waits for the click:
 * one that is still on its way would bring this window back in front of the next one.
 */
async function clickOnce(): Promise<void> {
  const { hands } = here.agent.test.display;
  // The check before this one can have ended in another window of theirs.
  await goTo(Number(await here.inExtension('chrome.windows.getAll().then(([{ id }]) => id)')));
  const { x, y } = await cornerOfFront(here, 'left');
  await hands.move(x + 200, y + 55);
  const from = seen(here.site, 'left').length;
  const before = await hands.front();
  await hands.click();
  // A window on macOS that is not in front takes the first click for itself, and its page hears nothing.
  await until(
    'the click has arrived',
    async () =>
      seen(here.site, 'left')
        .slice(from)
        .some(({ type }) => type === 'click' || type === 'focus') || (await hands.front()) !== before,
  );
}

/**
 * The person goes to a window of theirs. Gives its name on the screen. More than once if need be: the first who comes
 * where a tab was just made is not taken for the person.
 */
async function goTo(window: number): Promise<string> {
  const { hands } = here.agent.test.display;
  const isThere = async (): Promise<boolean> =>
    (await here.inExtension(
      `chrome.windows.getAll().then((all) => all.find(({ focused }) => focused)?.id === ${window})`,
    )) === true;
  return until('the person is there', async () => {
    if (!(await isThere())) {
      await here.inExtension(`chrome.windows.update(${window}, { focused: true })`);
      return false;
    }
    // The browser says so a moment before the screen shows it, and before the front has gone back.
    await new Promise((later) => setTimeout(later, 300));
    const front = await hands.front();
    return (await isThere()) && front;
  });
}

/** Opens tabs until none that waited is left, so that Vivaldi has to make some. After each `inFront` must be there. */
async function openTabs(count: number, inFront: () => Promise<string | undefined>): Promise<void> {
  const { agent, site } = here;
  const { hands } = agent.test.display;
  const pages: Page[] = [];
  for (let at = 0; at < count; at++) {
    const page = await agent.open(site.url('observe.html'));
    pages.push(page);
    // By then what the new tab does to the windows has been done.
    await page.locator('#text').click();
    let [front, wanted] = ['', await inFront()];
    await until('the front has settled', async () => {
      [front, wanted] = [await hands.front(), await inFront()];
      return front === wanted;
    }).catch(() => assert.equal(front, wanted, `after ${at + 1} tabs the person's window is in front`));
  }
  for (const page of pages) await page.close();
}

test(
  'who goes to another window of theirs at the moment a tab is made in the one they were in stays there',
  {
    ...IN_TIME,
    skip: IN_TIME.skip || (KIND !== 'vivaldi' && 'only Vivaldi makes new tabs beside those of the person'),
  },
  async () => {
    await clickOnce();
    const ordinary = "chrome.windows.getAll({ windowTypes: ['normal'], populate: true })";
    const persons = `${ordinary}.then((all) => all.flatMap(({ id, tabs }) =>
      tabs.some(({ url }) => url === chrome.runtime.getURL('agents.html')) ? [] : [id]))`;
    if (((await here.inExtension(persons)) as number[]).length < 2)
      await here.inExtension(`chrome.windows.create({ url: ${JSON.stringify(here.site.url('still.html'))} })`);
    const [one = 0, other = 0] = (await here.inExtension(persons)) as number[];
    const names = new Map([
      [one, await goTo(one)],
      [other, await goTo(other)],
    ]);
    assert.notEqual(names.get(one), names.get(other));
    // From outside it would be too late: the window comes to the front 10 to 60 ms after the tab is made. Several can be
    // made in a row, and nobody goes to a window and back in less than a second.
    await here.inExtension(`(() => {
      globalThis.personIsIn = ${other};
      let since = Date.now();
      globalThis.leaves = ({ windowId }) => {
        if (windowId !== globalThis.personIsIn || Date.now() - since < 1_000) return;
        since = Date.now();
        globalThis.personIsIn = windowId === ${one} ? ${other} : ${one};
        void chrome.windows.update(globalThis.personIsIn, { focused: true });
      };
      chrome.tabs.onCreated.addListener(globalThis.leaves);
    })()`);
    try {
      await openTabs(12, async () => names.get(Number(await here.inExtension('globalThis.personIsIn'))));
    } finally {
      await here.inExtension('chrome.tabs.onCreated.removeListener(globalThis.leaves)');
    }
  },
);

test('a small window of the person stays in front, also when tabs are made in another one', IN_TIME, async () => {
  await clickOnce();
  const url = JSON.stringify(here.site.url('still.html'));
  const make = `chrome.windows.create({ url: ${url}, type: 'popup', width: 400, height: 300 }).then(({ id }) => id)`;
  const window = Number(await here.inExtension(make));
  const small = await goTo(window);
  await openTabs(8, async () => small);
  await here.inExtension(`chrome.windows.remove(${window})`);
});

test(
  'a window that the person made out of the tab of an agent is theirs, also when its page opens a tab there',
  LIMIT,
  async () => {
    await clickOnce();
    const { agent, site } = here;
    const page = await agent.open(site.url('still.html'));
    const tab = String(agent.browser.tabOf(page));
    const window = Number(await here.inExtension(`chrome.windows.create({ tabId: ${tab} }).then(({ id }) => id)`));
    const front = await goTo(window);
    const url = JSON.stringify(site.url('observe.html'));
    await page.evaluate(
      `document.body.innerHTML = '<a target="_blank">Opens a tab</a>'; document.querySelector('a').href = ${url}`,
    );
    const [opened] = await Promise.all([page.context().waitForEvent('page'), page.locator('a').click()]);
    await opened.locator('#text').click();
    await until('it is in front again', async () => (await agent.test.display.hands.front()) === front);
    await opened.close();
  },
);
