// Windows that print the moment they open, before tabctl has reached them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../harness/outside.ts';
import { LIMIT, windowsWorld, wordsOf } from './start.ts';

const here = windowsWorld();

for (const [way, words] of [
  ['window', /^Written invoice$/],
  ['window that prints itself', /^Boarding pass$/],
] as const)
  test(`print: ${way}`, LIMIT, async () => {
    const name = here.name();
    const page = await here.agent.open(here.site.url(`windows/print.html?page=${name}`));
    const since = here.told.length;
    await page.locator(`#go-${way.replaceAll(' ', '-')}`).click();
    const prints = () =>
      here.told.slice(since).flatMap((one) => (one.about === 'window' && one.is === 'printed' ? one : []));
    const printed = await until('the PDF', () => prints()[0]);
    assert.match(wordsOf(printed), words);
    await here.site.wait(name, 'went on');
    await page.locator('#count').click();
    assert.equal(await page.locator('#count').textContent(), '1');
    await here.windows.over(here.script);
    assert.equal(prints().length, 1, 'it was printed once');
    await page.close();
  });
