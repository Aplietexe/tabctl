import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { until } from '../../harness/outside.ts';
import { completeIn, download, LIMIT, oneWorld, personDownloads, read } from './start.ts';

const here = oneWorld();

test('12 scripts and the person download from one address at once: each gets its own', LIMIT, async () => {
  const scripts = await Promise.all(
    Array.from({ length: 12 }, async () => {
      const [script, name] = [here.script(), here.name()];
      return { script, name, page: await script.open(name) };
    }),
  );
  const persons = [0, 1, 2].map(() => personDownloads(here, '/same'));
  const given = await Promise.all(
    scripts.map(async ({ script, page }, i) =>
      read(await here.files.give(script, await download(page, i % 2 ? '#same' : '#saved'))),
    ),
  );
  await Promise.all(persons);
  assert.deepEqual(
    given.map((content) => [content]),
    scripts.map(({ name }) => here.server.sent.get(name)),
  );
  assert.deepEqual(
    scripts.flatMap(({ script }) => script.facts),
    [],
  );
  const theirs = await until('the person to have all three', () => {
    const sent = here.server.sent.get('person') ?? [];
    return sent.length === 3 && here.saved().filter((file) => sent.includes(read(file))).length === 3 && sent;
  });
  assert.deepEqual(
    here.ours().filter((file) => theirs.includes(read(file))),
    [],
    'nothing of the person’s is in our folders',
  );
});

test(
  'a window that is only there for a download: the page behind it has the event, and the file is right',
  LIMIT,
  async () => {
    const script = here.script();
    const name = here.name();
    const page = await script.open(name);
    for (let i = 0; i < 6; i++) {
      const got = read(await here.files.give(script, await download(page, '#blank')));
      assert.equal(got, here.server.sent.get(name)?.[i]);
    }
    assert.deepEqual(script.facts, []);
  },
);

test('all the ways in which a page can start one', LIMIT, async () => {
  const script = here.script();
  const name = here.name();
  const page = await script.open(name, true);
  const give = async (selector: string) => read(await here.files.give(script, await download(page, selector)));
  assert.equal(await give('#post'), here.server.sent.get(name)?.[0]);
  assert.equal(await give('#sent-on'), here.server.sent.get(name)?.[1]);
  assert.equal(await give('#blob'), `blob of ${name}`);
  assert.equal(await give('#data'), 'x'.repeat(3_000_000));
  // the browser names some of these addresses with this end and some without it
  await page.evaluate(() => {
    for (const link of document.querySelectorAll<HTMLAnchorElement>('#same, #blank, #sent-on')) link.href += '#part';
  });
  for (const [i, selector] of ['#same', '#blank', '#sent-on'].entries())
    assert.equal(await give(selector), here.server.sent.get(name)?.[2 + i]);
  const frame = page.frameLocator('#other');
  for (const [i, selector] of ['#same', '#saved', '#blank'].entries()) {
    const [made] = await Promise.all([page.waitForEvent('download'), frame.locator(selector).click()]);
    assert.equal(read(await here.files.give(script, made)), here.server.sent.get(`${name}-inner`)?.[i]);
  }
  assert.deepEqual(script.facts, []);
  await here.files.over(script);
  assert.deepEqual(script.facts, []);
});

test('14 at once through frames, in the page and in a frame of another site: all are there', LIMIT, async () => {
  const script = here.script();
  const page = await script.open(here.name(), true);
  const given: Promise<string>[] = [];
  page.on('download', (made) => given.push(here.files.give(script, made)));
  await page.click('#frames');
  await until('14 downloads', () => given.length === 14);
  await page.frameLocator('#other').locator('#frames').click();
  await until('14 more', () => given.length === 28);
  const all = await Promise.all(given);
  const papers = Array.from({ length: 28 }, (_, i) => `paper ${i % 14}`);
  assert.deepEqual(all.map(read).toSorted(), papers.toSorted());
  assert.equal(new Set(all.map((file) => path.basename(file))).size, 28);
});

test('14 at once through links: what the browser drops is named', LIMIT, async () => {
  const script = here.script();
  const page = await script.open(here.name());
  const given: Promise<string>[] = [];
  page.on('download', (made) => given.push(here.files.give(script, made)));
  await page.click('#links');
  await until('ten downloads', () => given.length >= 10);
  // whatever else comes was there within the same moment
  await page.evaluate(() => new Promise((done) => setTimeout(done, 300)));
  const papers = (await Promise.all(given)).map(read);
  await here.files.over(script);
  const said = script.said();
  for (let i = 0; i < 14; i++)
    assert.ok(papers.includes(`paper ${i}`) || said.includes(here.server.url(`/paper?i=${i}`)), `paper ${i}: ${said}`);
  if (papers.length < 14) assert.match(said, new RegExp(`asked for ${14 - papers.length} download`));
});

test('sites may start several downloads only while an agent uses a tab', LIMIT, async () => {
  const setting = () =>
    here.inExtension(
      `chrome.contentSettings.automaticDownloads.get({ primaryUrl: ${JSON.stringify(here.server.url('/'))} }).then(({ setting }) => setting)`,
    );
  await until('it is allowed', async () => (await setting()) === 'allow');
  const { browser } = here.agent;
  await Promise.all(browser.context.pages().map((page) => browser.letGo(browser.tabOf(page) ?? (0 as never))));
  await until('it is as before', async () => (await setting()) === 'ask');
});

test('the person’s downloads are not looked at, also between those of a script', LIMIT, async () => {
  const script = here.script();
  const page = await script.open(here.name());
  await here.files.give(script, await download(page, '#same'));
  const before = here.ours();
  await personDownloads(here, '/big');
  await completeIn(here, /^all of it is needed/);
  await here.files.over(script);
  assert.deepEqual(here.ours(), before);
  assert.deepEqual(script.facts, []);
});
