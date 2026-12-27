// Whatever a page tries to open, the person keeps the front: at once, at the agent's next page there, and when the tab
// goes. Agents think between two steps, so all of it happens in tabs that have been there for a while. In its first seconds
// a new tab may bring its window to the front, and then it goes back whatever the reason.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { LIMIT, windowsWorld } from './start.ts';

const here = windowsWorld();
const PERSONS = 'chrome.windows.getAll().then(([{ focused }]) => focused)';
const GOES_BACK =
  'chrome.windows.getAll().then(([{ id }]) => chrome.windows.update(id, { focused: true })).then(() => true)';
const BUTTONS = "[...document.querySelectorAll('button, input[type=file]')].map(({ id }) => id).filter(Boolean)";

for (const file of ['wants', 'pickers', 'print', 'full', 'looks', 'apps'])
  test(`the person keeps the front: ${file}.html`, LIMIT, async () => {
    const open = () => here.agent.open(here.site.url(`windows/${file}.html?page=${here.name()}`));
    const first = await open();
    const ways = ((await first.evaluate(BUTTONS)) as string[]).filter((id) => id !== 'count');
    assert.ok(ways.length > 0);
    await first.close();
    const pages = await Promise.all(ways.map(async (id) => ({ id, page: await open() })));
    await sleep(4_000);
    const wrong: string[] = [];
    const look = async (when: string): Promise<void> => {
      // It comes within 50 ms and goes back at once.
      await sleep(300);
      if ((await here.inExtension(PERSONS)) === true) return;
      await sleep(1_000);
      if ((await here.inExtension(PERSONS)) === true) return;
      wrong.push(when);
      await here.inExtension(GOES_BACK);
    };
    for (const { id, page } of pages) {
      await page.locator(`[id="${id}"]`).click();
      await look(id);
      // what the click began can end only now
      await sleep(1_000);
      await page.goto(here.site.url('form.html?page=another').replace('site.test', 'localhost'));
      await look(`${id}, and another site after it`);
      await page.close();
      await look(`${id}, and the tab closed after it`);
    }
    assert.deepEqual(wrong, []);
  });
