// Chrome is set to ask the person where to save each download.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { download, LIMIT, oneWorld } from './start.ts';

const here = oneWorld({ asks: true });

test('nobody waits for the person, and the script hears why and what helps', LIMIT, async () => {
  const script = here.script();
  const name = here.name();
  const page = await script.open(name);
  await assert.rejects(here.files.give(script, await download(page, '#same')), /did not arrive whole/);
  await here.files.over(script);
  const said = script.said();
  assert.match(
    said,
    /asks the person where to save it, because "Ask where to save each file before downloading" is on/,
  );
  const url = /context\.request\.get\("([^"]+)"\)/.exec(said)?.[1] ?? '';
  assert.equal(url, here.server.url('/same'));
  const { context } = here.agent.browser;
  assert.match((await (await context.request.get(url)).body()).toString(), /^file \d+ for /);
});
