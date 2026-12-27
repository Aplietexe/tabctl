// What a click hits can move while the button of the mouse is down. The release is held back here until it has.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { Channel } from '../../../src/program/channel.ts';
import type { Op, Ops } from '../../../src/shared/channel.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { LIMIT, oneWorld } from './start.ts';

const here = oneWorld();

/** What happens before the next release in a tab goes to the browser. */
const holds = new Map<TabId, () => Promise<unknown>>();
const send = Reflect.get(Channel.prototype, 'ask');
Channel.prototype.ask = async function <O extends Op>(
  this: Channel,
  op: O,
  give: Ops[O]['give'],
): Promise<Ops[O]['get']> {
  if (op === 'cdp' && 'params' in give && give.params['type'] === 'mouseReleased') {
    const first = holds.get(give.tab);
    holds.delete(give.tab);
    await first?.();
  }
  return send.call(this, op, give) as Promise<Ops[O]['get']>;
};

async function clickWhile(address: string, happens: (tab: TabId) => Promise<unknown>): Promise<Page> {
  const page = await here.agent.open(here.site.url(address));
  const tab = here.agent.browser.tabOf(page);
  assert.ok(tab !== undefined);
  let happened: Promise<unknown> | undefined;
  holds.set(tab, () => (happened = happens(tab)));
  await page.locator('#save').click();
  assert.ok(happened);
  await happened;
  return page;
}

test('the window gets another size: the click arrives all the same', LIMIT, async () => {
  const name = here.name();
  const page = await clickWhile(`moves.html?page=${name}`, async (tab) => {
    // In front of that window: in Chrome the other tabs get the new size only once they are.
    const narrower = `chrome.tabs.update(${tab}, { active: true }).then(({ windowId }) => chrome.windows.get(windowId))
      .then(({ id, width }) => chrome.windows.update(id, { width: width - 200 }))`;
    await Promise.all([here.site.wait(name, 'resized'), here.inExtension(narrower)]);
  });
  await here.site.wait(name, 'clicked');
  assert.equal(here.site.of(name, 'clicked').length, 1);
  await page.close();
});

test('the page moves it when it is pressed: it is not pressed again', LIMIT, async () => {
  const name = here.name();
  const page = await clickWhile(`moves.html?itself&page=${name}`, () => here.site.wait(name, 'pressed'));
  // Whatever comes of a second try is there before this.
  await page.locator('#save').hover();
  assert.equal(here.site.of(name, 'pressed').length, 1);
  await page.close();
});
