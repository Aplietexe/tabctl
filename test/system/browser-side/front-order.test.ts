import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openAnotherApp } from '../../harness/hands.ts';
import { until } from '../../harness/outside.ts';
import { LIMIT, oneWorld } from './start.ts';

const here = process.platform === 'win32' ? oneWorld() : undefined;

test('coming back to Chrome from Notepad shows the same window', { ...LIMIT, skip: !here }, async (t) => {
  assert.ok(here);
  const { hands } = here.agent.test.display;
  const persons = await hands.front();
  const app = await openAnotherApp();
  try {
    assert.ok(app.chromeWindows);
    assert.deepEqual(await app.chromeWindows(), [persons]);
    const seen = await hands.appsInFront(() => here.agent.open(here.site.url('still.html')));
    assert.deepEqual(
      seen.map(({ app }) => app),
      ['notepad'],
    );
    const order = await app.chromeWindows();
    assert.equal(order.length, 2);
    // Click where both Chrome windows are, just below Notepad. Closing Notepad can give the keyboard
    // back to the old window even when the new one covers it.
    const [, top, , height] = await app.place();
    const left = await here.inExtension('chrome.windows.getAll().then(all => Math.max(...all.map(w => w.left)))');
    await hands.move(Number(left) + 80, top + height + 30);
    await hands.click();
    const back = await until('Chrome is in front again', async () => {
      const now = await hands.front();
      return order.includes(now) && now;
    });
    t.diagnostic(`before: ${persons}, behind Notepad: ${order.join(' ')}, back: ${back}`);
    assert.equal(order[0], persons);
    assert.equal(back, persons);
    assert.deepEqual(await app.chromeWindows(), order);
  } finally {
    await app.close();
  }
});
