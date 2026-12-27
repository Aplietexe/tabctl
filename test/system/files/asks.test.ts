// The browser asks the person where to save each download. Vivaldi comes like that, in Chrome it is a setting.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../harness/outside.ts';
import { download, LIMIT, oneWorld, VIVALDI } from './start.ts';

const here = oneWorld({ asks: true });

test('nobody waits for the person, and the script hears why and what helps', LIMIT, async () => {
  const script = here.script();
  const name = here.name();
  const page = await script.open(name);
  const { events } = here.agent;
  const brokenOff = (): number => events.filter((event) => event.on === 'refused' && event.answer).length;
  if (VIVALDI) {
    // it tells nobody that a page asked for a file
    await Promise.all([assert.rejects(page.waitForEvent('download', { timeout: 2_000 })), page.click('#same')]);
    await page.click('#blob');
    await page.click('#blank');
    await until('the browser broke both off', () => brokenOff() === 2);
    assert.equal(here.server.sent.get(name)?.length, 2);
  } else await assert.rejects(here.files.give(script, await download(page, '#same')), /did not arrive whole/);
  await here.files.over(script);
  const said = script.said();
  if (VIVALDI)
    assert.match(
      said,
      /asked for 3 downloads that the browser had not started.*"Save Files to Default Location Without Asking"/,
    );
  else
    assert.match(
      said,
      /asks the person where to save it, because "Ask where to save each file before downloading" is on/,
    );
  const url = /context\.request\.get\("([^"]+)"\)/.exec(said)?.[1] ?? '';
  assert.equal(url, here.server.url('/same'));
  const { context } = here.agent.browser;
  assert.match((await (await context.request.get(url)).body()).toString(), /^file \d+ for /);
});
