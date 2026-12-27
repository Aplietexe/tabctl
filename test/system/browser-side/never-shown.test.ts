// The person's window fills the screen before the agents' window opens or comes back, and nothing of that one ever shows. On
// Windows that is usual after a restart of the browser.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIMIT, oneWorld } from './start.ts';

const here = oneWorld();
const options =
  process.platform === 'darwin'
    ? {
        ...LIMIT,
        skip: "On a Mac nobody can keep a window above another app's, and a strip of the agents' window shows.",
      }
    : LIMIT;

test('in a window that never showed every tab hears its first click, and soon', options, async () => {
  await here.agent.test.display.hands.cover();
  for (let count = 0; count < 6; count++) {
    const name = here.name();
    const page = await here.agent.open(here.site.url(`still.html?page=${name}`));
    const from = Date.now();
    await page.locator('#save').click();
    await here.site.wait(name, 'clicked');
    const took = Date.now() - from;
    assert.ok(took < LIMIT.timeout / 4, `the click came after ${took} ms`);
  }
});
