// A tab of the person in the same process as a page that an agent uses. Some settings of the browser count for all of a
// process, so what is done for the agent's page can reach the person's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { until } from '../../harness/outside.ts';
import { LIMIT, windowsWorld } from './start.ts';

const here = windowsWorld({ shares: true });

test('a page of the person hears nothing while one of the same site is printed', LIMIT, async () => {
  const beside = 'windows/print.html?page=beside';
  await here.persons(beside);
  const { outside } = here.agent.test;
  const person = await outside.session(({ type, url }) => type === 'page' && url.endsWith(beside));
  const heard = `['online', 'offline', 'languagechange', 'resize', 'beforeprint'].forEach((name) => addEventListener(name, () => (heard += name + ' ')))`;
  await person.run(`globalThis.heard = ''; ${heard}`);
  const page = await here.agent.open(here.site.url('windows/print.html?page=printed'));
  await page.locator('#go-simple').click();
  await here.windows.over(here.script);
  assert.equal(here.factsOf(here.tabOf(page)).length, 1);
  assert.equal(await person.run('heard'), '');
  assert.equal(await person.run('navigator.onLine'), true);
  // They do share a process: this reaches both.
  const offline = { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 };
  await here.agent.browser.cdp(here.tabOf(page), 'Network.emulateNetworkConditions', offline);
  await until('the page of the person hears it', async () => (await person.run('heard')) === 'offline ');
  person.close();
  await page.close();
});
