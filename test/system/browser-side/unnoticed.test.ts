// A site must notice nothing of tabctl. One page writes down all it can observe. A person uses it with a real mouse and
// real keys, and an agent uses another copy of it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FrameLocator, Page } from 'playwright-core';
import { until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import { cornerOfFront, onlyOf, type Seen, seen, steps, withoutFlicker } from './observed.ts';
import { LIMIT, oneWorld, VIVALDI } from './start.ts';

const here = oneWorld('observe.html?page=hand');

/** Asks the page itself what else it sees, or only for a mark. Whatever happened before has arrived by then. */
async function look(page: string, what: 'look' | 'mark' = 'look'): Promise<Seen> {
  const last = (): Seen | undefined => seen(here.site, page).findLast(({ type }) => type === what);
  const before = last();
  const from = await here.agent.test.outside.session(({ url }) => url.includes(`observe.html?page=${page}`));
  await from.run(`location.hash = '#${what}'`);
  const now = await until(`${page} has answered`, () => last() !== before && last());
  await from.run("location.hash = ''");
  from.close();
  return now;
}

/**
 * Turns the wheel down, or up again, and waits until the page has come to rest there: by hand it glides, and what comes
 * next would hit something else. On the way it can say more than once that it has come to rest.
 */
async function scrolls(name: string, way: 'down' | 'up', turn: () => unknown): Promise<void> {
  const from = seen(here.site, name).length;
  await turn();
  await until(`${name} has scrolled ${way}`, () => {
    const last = seen(here.site, name)
      .slice(from)
      .findLast(({ type }) => type === 'scrollend');
    return last && (way === 'up') === (last['top'] === 0);
  });
}

/** What both do: click and type in a field, delete, leave it, tick, press, choose a word, turn the wheel. */
async function byHand(at: { x: number; y: number }, name: string): Promise<void> {
  const { hands } = here.agent.test.display;
  const go = async (x: number, y: number): Promise<void> => {
    const from = seen(here.site, name).length;
    // Pressed sooner, the page of a slow Mac hears first of the button and only then that the mouse is there.
    await until(`${name} has heard the mouse`, async () => {
      // a hand comes from somewhere
      for (const away of [3, 0]) await hands.move(at.x + x - away, at.y + y - away);
      return seen(here.site, name)
        .slice(from)
        .some(({ type }) => type === 'mousemove');
    });
  };
  // Vivaldi can hand a key to the page before the click that came first. No person is that fast.
  const click = async (times = 1): Promise<void> => {
    const heard = (): number => seen(here.site, name).filter(({ type }) => type === 'click').length;
    const before = heard();
    await hands.click(times);
    await until(`${name} has heard the click`, () => heard() >= before + times);
  };
  await go(140, 55);
  await click();
  await hands.press('A', 'b', ' ', '1', '!', 'Backspace', 'Tab');
  await go(140, 115);
  await click();
  await go(140, 175);
  await click();
  await go(100, 235);
  await click(2);
  await hands.press('Escape');
  for (const way of ['down', 'up'] as const) await scrolls(name, way, () => hands.wheel(way));
}
/** Turns the wheel as far as the person did in the page `like`: a notch is not the same everywhere. */
async function byAgent(page: Page, part: Page | FrameLocator, name: string, like: string): Promise<void> {
  const position = { x: 100, y: 15 };
  await part.locator('#text').click({ position });
  for (const key of ['A', 'b', 'Space', '1', '!', 'Backspace', 'Tab']) await page.keyboard.press(key);
  await part.locator('#tick').click({ position });
  await part.locator('#button').click({ position });
  await part.locator('#words').dblclick({ position: { x: 60, y: 15 } });
  await page.keyboard.press('Escape');
  const turns = seen(here.site, like).filter(({ type }) => type === 'wheel');
  for (const turn of turns.map(({ deltaY }) => Number(deltaY)))
    await scrolls(name, turn > 0 ? 'down' : 'up', () => page.mouse.wheel(0, turn));
}

test('clicks, keys and the wheel say the same as by hand, also in a frame of another site', LIMIT, async () => {
  const { site } = here;
  await until('the frame is there', () => seen(site, 'hand-frame').length > 0);
  const { x, y } = await cornerOfFront(here, 'hand');
  const from = seen(site, 'hand').length;
  const fromInside = seen(site, 'hand-frame').length;
  await byHand({ x, y }, 'hand');
  await byHand({ x: x + 400, y: y + 20 }, 'hand-frame');

  const page = await here.agent.open(site.url('observe.html?page=agent'));
  await until('the frame is there', () => seen(site, 'agent-frame').length > 0);
  await byAgent(page, page, 'agent', 'hand');
  await byAgent(page, page.frameLocator('#frame'), 'agent-frame', 'hand-frame');

  const [byPerson, byAgents] = [await look('hand'), await look('agent')];
  for (const [part, start] of [
    ['', from],
    ['-frame', fromInside],
  ] as const) {
    const hand = seen(site, `hand${part}`).slice(start);
    const agent = seen(site, `agent${part}`);
    assert.ok(agent.length > 60, `${agent.length} events`);
    assert.deepEqual(steps(agent), steps(withoutFlicker(hand)));
    const done = agent.filter(({ type }) => !/^(mutation|ready|mark|look|resize|focus|blur)$/.test(type));
    assert.deepEqual(onlyOf(done, hand), []);
  }

  // What the page sees without any event.
  // A worker is started by us, and the page looks for 3 s whether it is there.
  const looks = ['webdriver', 'looked', ...(IS_SLOW ? [] : ['worker']), 'changed', 'added', 'draws', 'window', 'marks'];
  for (const what of looks)
    assert.deepEqual(
      byAgents[what],
      byPerson[what],
      `${what}, with ${String(byAgents['sizes'])} and by hand ${String(byPerson['sizes'])}`,
    );
  assert.deepEqual([byAgents['visible'], byAgents['focus']], ['visible', true]);
  const headers = (name: string) =>
    site.requests
      .filter(({ path }) => path.includes(`page=${name}`))
      .map(({ headers: sent }) => Object.entries(sent).map((pair) => pair.join(': ')));
  assert.deepEqual(headers('agent'), headers('hand'));

  // Where the page is on the screen fits the window that it sees.
  const corner = (events: readonly Seen[], { sizes }: Seen): number[] => {
    const click = events.findLast(({ type }) => type === 'click');
    const [px = 0, py = 0] = (click?.['fromScreen'] ?? []) as number[];
    const [, , , , wx = 0, wy = 0] = sizes as number[];
    return [px - wx, py - wy];
  };
  const [left = 0, top = 0] = corner(seen(site, 'hand').slice(from), byPerson);
  // Around the page is what the window has there. By hand a little more: Chrome's "… started debugging this browser".
  const frame = ({ sizes }: Seen): readonly [number, number] => {
    const [innerWidth = 0, innerHeight = 0, outerWidth = 0, outerHeight = 0] = sizes as number[];
    return [outerWidth - innerWidth, outerHeight - innerHeight];
  };
  // Chrome counts the place of a click in a tab behind from the corner of the window, and on Linux without its edges.
  const chromes = { linux: [0, 0], darwin: frame(byAgents) }[process.platform as string] ?? [left, 0];
  assert.deepEqual(corner(seen(site, 'agent'), byAgents), VIVALDI ? [left, top] : chromes);
  const [[side, bars], [sideByHand, barsByHand]] = [frame(byAgents), frame(byPerson)];
  assert.equal(side, sideByHand);
  assert.ok(bars <= barsByHand && bars >= barsByHand - 60, `${bars} above the page, ${barsByHand} by hand`);
  await page.close();
});

test('connecting, reading, a picture and letting go look like a glance at the tab', LIMIT, async () => {
  const { browser } = here.agent;
  const { site } = here;
  /** What page and frame hear while something happens. */
  const during = async (name: string, act: () => Promise<unknown>): Promise<Set<string>> => {
    await until('the frame is there', () => seen(site, `${name}-frame`).length > 0);
    // Then it has loaded, and what it said before has arrived.
    await look(name, 'mark');
    const from = ['', '-frame'].map((part) => seen(site, name + part).length);
    await act();
    await look(name, 'mark');
    return new Set(['', '-frame'].flatMap((part, at) => seen(site, name + part).slice(from[at])).map((e) => e.type));
  };

  const glanced = await here.persons('observe.html?page=glance');
  const [front] = (await browser.call('tabs', {})).filter(({ active, agents }) => active && !agents);
  const glance = async (): Promise<number> => {
    for (const [tab, now] of [
      [glanced, 'visible'],
      [front!.id, 'hidden'],
    ] as const) {
      await here.inExtension(`chrome.tabs.update(${tab}, { active: true }).then(() => 0)`);
      if (!VIVALDI)
        await until(`the page is ${now}`, () =>
          seen(site, 'glance').some(({ type, visible }) => type === 'visibilitychange' && visible === now),
        );
    }
    return Date.now();
  };
  const byPerson = await during('glance', async () => {
    let last = await glance();
    // Vivaldi tells the page of both only afterwards. If it was too short for it, not at all.
    await until('the page has heard of it', async () => {
      if (Date.now() - last > 2_000) last = await glance();
      return ['visibilitychange', 'focus', 'blur'].every((what) =>
        seen(site, 'glance').some(({ type }) => type === what),
      );
    });
  });

  const tab = await here.persons('observe.html?page=read');
  const byAgent = await during('read', async () => {
    const page = await browser.connect(tab, 'person');
    assert.equal(await page.title(), 'Observes');
    assert.match(await page.locator('body').ariaSnapshot(), /button "Button"/);
    assert.equal(await browser.quietly(() => page.evaluate('document.title')), 'Observes');
    assert.equal(await page.frameLocator('#frame').locator('#button').textContent(), 'Button');
    assert.equal(await page.locator('#button').isVisible(), true);
    assert.ok((await page.screenshot()).length > 1_000);
    assert.ok((await page.locator('#text').screenshot()).length > 100);
    await browser.letGo(tab);
    assert.equal(await page.title(), 'Observes');
    await browser.letGo(tab);
  });
  // Chrome's bar "is being debugged" takes its height from every page of the window, and only that. And a tab that was
  // opened behind hears of its first size when it first draws.
  byPerson.add('resize');
  assert.deepEqual(byAgent.difference(byPerson), new Set());
  const now = await look('read');
  const widths = seen(site, 'read').flatMap(({ type, sizes }) =>
    type === 'resize' || type === 'look' ? (sizes as number[]).slice(0, 1) : [],
  );
  assert.equal(new Set(widths).size, 1);

  assert.deepEqual([now['changed'], now['marks'], now['looked'], now['ever']], [[], '', 0, false]);
  for (const one of [tab, glanced]) await browser.close(one);
});
