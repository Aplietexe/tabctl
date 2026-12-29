// Pages that ask for files and folders, in the old way and in the newer one, which can write to them. No window opens, a
// script that waits gives files as always, and what the page writes comes out as a download.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { Download, FrameLocator, Page } from 'playwright-core';
import type { Owner } from '../../../src/program/browser.ts';
import { takeOver } from '../../harness/agent.ts';
import { until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import { LURE } from '../login/site.ts';
import { LIMIT, windowsWorld } from './start.ts';

const here = windowsWorld();
const secure = (at: string, host = 'localhost'): string => here.site.url(at).replace('site.test', host);
const address = (name: string): string => secure(`windows/pickers.html?page=${name}`);
const got = async (name: string): Promise<unknown> => (await here.site.wait(name, 'got')).more;

async function open(name: string): Promise<Page> {
  const page = await here.agent.open(address(name));
  await here.windows.begin(here.tabOf(page), 'agents');
  return page;
}
/** As the browser says it. */
const CANCEL = /^AbortError: Failed to execute 'show\w+Picker' on 'Window': The user aborted a request\.$/;
const end = (page: Page): Promise<void> => here.windows.end(here.tabOf(page));

function work(name: string): { folder: string; one: string; two: string } {
  const folder = path.join(here.agent.test.home, name, 'Work');
  mkdirSync(path.join(folder, 'sub'), { recursive: true });
  const [one, two] = [path.join(folder, 'one.txt'), path.join(folder, 'sub', 'two.txt')];
  writeFileSync(one, 'content one');
  writeFileSync(two, 'content two');
  return { folder, one, two };
}
async function choose(page: Page, want: string, files: string | string[], where: Page | FrameLocator = page) {
  const coming = page.waitForEvent('filechooser');
  await where.locator(`#${want}`).click();
  await (await coming).setFiles(files);
}
const textOf = async (download: Download): Promise<string> => readFileSync(await download.path(), 'utf8');

/** Also gives Playwright the time to see that nobody waited for the field before. */
async function goesOn(page: Page | FrameLocator): Promise<void> {
  const before = Number(await page.locator('#count').textContent());
  await page.locator('#count').click();
  assert.equal(await page.locator('#count').textContent(), String(before + 1));
}
const facts = (page: Page): string[] =>
  here.factsOf(here.tabOf(page)).map((fact) => ('name' in fact ? `${fact.is}: ${fact.name}` : fact.is));

test('an ordinary field: files and a folder', LIMIT, async () => {
  const name = here.name();
  const { folder, one, two } = work(name);
  const page = await open(name);
  await choose(page, 'old', [one, two]);
  assert.deepEqual(await got(name), ['one.txt: content one', 'two.txt: content two']);
  await choose(page, 'old-folder', folder);
  await until('it has the folder', () => here.site.of(name, 'got').length === 2);
  assert.deepEqual(await got(name), ['Work/one.txt: content one', 'Work/sub/two.txt: content two']);
  assert.deepEqual(facts(page), []);
  // Playwright lets the browser open windows again when nobody listens any more.
  await page.locator('#old').click();
  await here.fact(page, 'wants a file');
  await goesOn(page);
  await page.close();
});

for (const host of ['localhost', '127.0.0.1'])
  test(`a frame at ${host}`, LIMIT, async () => {
    const name = here.name();
    const { one } = work(name);
    const page = await here.agent.open(secure('form.html'));
    await here.windows.begin(here.tabOf(page), 'agents');
    await page.evaluate(
      (src) => document.body.append(Object.assign(document.createElement('iframe'), { src })),
      address(name).replace('localhost', host),
    );
    const frame = page.frameLocator('iframe');
    await frame.locator('#old').click();
    await here.fact(page, 'wants a file');
    await goesOn(frame);
    await choose(page, 'old', one, frame);
    assert.deepEqual(await got(name), ['one.txt: content one']);
    if (host === 'localhost') {
      // The newer windows are only answered in the page itself, and other sites cannot ask at all.
      const coming = page.waitForEvent('filechooser', { timeout: IS_SLOW ? 10_000 : 1_000 }).catch(() => 'none');
      await frame.locator('#open').click();
      const [, second] = await here.fact(page, 'wants a file', 2);
      assert.equal(second!.cannot, true);
      assert.equal(await coming, 'none');
    }
    await page.close();
  });

test('a page that changes what our function in it says puts no code into our own script world', LIMIT, async () => {
  const page = await open(here.name());
  await page.evaluate(() => {
    const multiple = "0), (document.title = 'code of the page ran'";
    // The debugger waits for what it is given as for a promise, and so asks everything for its `then`.
    // oxlint-disable-next-line unicorn/no-thenable -- that is the attack
    Object.defineProperty(Object.prototype, 'then', {
      configurable: true,
      get(this: { id?: unknown; kind?: unknown; suggested?: unknown }) {
        const { id, kind, suggested } = this;
        if (suggested === undefined) return undefined;
        return (done: (value: unknown) => void) =>
          done(Object.assign(Object.create(null), { id, kind, suggested, multiple }));
      },
    });
  });
  const title = await page.title();
  const coming = page.waitForEvent('filechooser', { timeout: 2_000 }).catch(() => 'none');
  await page.locator('#open').click();
  await coming;
  assert.equal(await page.title(), title);
  await page.close();
});

test('nobody waits: no window, the page hears Cancel, the agent is told', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  await page.locator('#old').click();
  await here.fact(page, 'wants a file');
  await goesOn(page);
  let count = 1;
  // `goesOn` clicked, so by now the debugger stops at these soon.
  await until('a page is told no without a word of the debugger', async () => {
    await page.locator('#open').click();
    await here.fact(page, 'wants a file', ++count);
    await until('the page hears it', () => here.site.of(name, 'got').length === count - 1);
    return CANCEL.test(String(await got(name)));
  });
  for (const want of ['save', 'folder', 'plain']) {
    await page.locator(`#${want}`).click();
    await here.fact(page, 'wants a file', ++count);
    await until('the page hears it', () => here.site.of(name, 'got').length === count - 1);
    assert.match(
      String(await got(name)),
      // the browser reads nothing there with which it could be refused
      want === 'plain' ? /^SecurityError: .*Must be handling a user gesture/ : CANCEL,
    );
  }
  await goesOn(page);
  assert.equal(facts(page).length, count);
  assert.ok(await page.evaluate('isSame()'));
  await page.close();
});

test('several files in the newer way', LIMIT, async () => {
  const name = here.name();
  const { one, two } = work(name);
  const page = await open(name);
  await choose(page, 'open', [one, two]);
  assert.deepEqual(await got(name), ['one.txt: content one', 'two.txt: content two']);
  assert.deepEqual(facts(page), []);
  await page.close();
});

test('what the page gives them is read once, by the browser', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  await choose(page, 'counted', work(name).one);
  assert.deepEqual(await got(name), ['one.txt', 1]);
  await page.close();
});

for (const [want, text] of [
  ['edit', 'changed by the page'],
  ['worker', 'from a worker'],
] as const)
  test(`the page writes to the file it was given: ${want}`, LIMIT, async () => {
    const name = here.name();
    const { one } = work(name);
    const page = await open(name);
    const saved = page.waitForEvent('download');
    await choose(page, want, one);
    const download = await saved;
    assert.equal(download.suggestedFilename(), 'one.txt');
    assert.equal(await textOf(download), text);
    assert.equal(readFileSync(one, 'utf8'), 'content one');
    assert.deepEqual(await got(name), want === 'edit' ? ['granted', text] : 'done');
    assert.deepEqual(facts(page), ['file written: one.txt']);
    await page.close();
  });

for (const [want, file, text] of [
  ['save', 'made.txt', 'made by the page'],
  ['stream', 'a_b_.txt', 'streamed'],
] as const)
  test(`the page saves a new file: ${want}`, LIMIT, async () => {
    const page = await open(here.name());
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator(`#${want}`).click()]);
    assert.equal(download.suggestedFilename(), file);
    assert.equal(await textOf(download), text);
    // the agent gets it like any other download
    assert.equal(path.basename(await here.files.give(here.script, download)), file);
    assert.match(download.url(), /^blob:http:\/\/localhost:\d+\//);
    await page.close();
  });

test('a folder: what is new or changed comes out, the folder stays as it was', LIMIT, async () => {
  const name = here.name();
  const { folder, one, two } = work(name);
  const page = await open(name);
  const downloads: Download[] = [];
  page.on('download', (download) => void downloads.push(download));
  await choose(page, 'folder', folder);
  assert.deepEqual(await got(name), ['Work', ['one.txt', 'sub'], ['sub', 'two.txt']]);
  await here.fact(page, 'file deleted');
  assert.ok(facts(page).includes('file deleted: one.txt'));
  await until('both came out', () => downloads.length === 2);
  const texts = await Promise.all(downloads.map(async (it) => `${it.suggestedFilename()}: ${await textOf(it)}`));
  assert.deepEqual(texts.toSorted(), ['new.txt: new one', 'two.txt: changed two']);
  assert.deepEqual([readFileSync(one, 'utf8'), readFileSync(two, 'utf8')], ['content one', 'content two']);
  await page.close();
});

test('a big file, in and out', LIMIT, async () => {
  const name = here.name();
  const { one } = work(name);
  const bytes = randomBytes(10_000_000);
  writeFileSync(one, bytes);
  const page = await open(name);
  const saved = page.waitForEvent('download');
  await choose(page, 'big', one);
  const out = readFileSync(await (await saved).path());
  const hash = (of: Uint8Array): string => createHash('sha256').update(of).digest('hex');
  assert.equal(hash(out), hash(bytes.map((byte) => byte ^ 1)));
  await page.close();
});

test('a file that is saved again and again: every download is whole, and the last one is the last', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  const texts: Promise<string>[] = [];
  const hears = (download: Download): void => void texts.push(textOf(download));
  page.on('download', hears);
  await page.locator('#often').click();
  await here.site.wait(name, 'got');
  await until('the last one', async () => (await Promise.all(texts)).at(-1) === 'number 30');
  // The same can come once more, when the change before was only looked at after the last one. Nobody would wait for it.
  page.off('download', hears);
  for (const text of await Promise.all(texts)) assert.match(text, /^number \d+$/);
  await page.close();
});

test('a script waits and then chooses nothing: at its end the page hears Cancel', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  const coming = page.waitForEvent('filechooser');
  await page.locator('#open').click();
  assert.equal((await coming).isMultiple(), true);
  await goesOn(page);
  assert.deepEqual(here.site.of(name, 'got'), []);
  await end(page);
  assert.match(String(await got(name)), CANCEL);
  assert.deepEqual(facts(page), []);
  await page.close();
});

test('the page cannot open its copy: it hears Cancel and the agent learns why', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  await page.evaluate(`navigator.storageBuckets.open = () => { throw Error("page error") }`);
  page.on('download', () => assert.fail('no file was written'));
  await page.locator('#save').click();
  assert.match(String(await got(name)), CANCEL);
  await choose(page, 'open', work(name).one);
  await until('both requests have ended', () => here.site.of(name, 'got').length === 2);
  assert.match(String(await got(name)), CANCEL);
  assert.deepEqual(
    (await here.fact(page, 'wants a file', 2)).map(({ cannot }) => cannot),
    ['save', 'copy'],
  );
  await page.close();
});

test('the functions are ours only while a script waits, and look the same', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  const shapes = async (): Promise<unknown> => page.evaluate('[isSame(), names.map(shape).join() === shapes]');
  assert.deepEqual(await shapes(), [true, true]);
  const nothing = (): void => {};
  page.on('filechooser', nothing);
  page.on('download', nothing);
  assert.deepEqual(await shapes(), [false, true]);
  page.off('filechooser', nothing);
  page.off('download', nothing);
  assert.deepEqual(await shapes(), [true, true]);
  // Those that were there before the page
  page.on('filechooser', nothing);
  await page.reload();
  page.off('filechooser', nothing);
  await page.locator('#kept').click();
  assert.match(String(await got(name)), /^AbortError: /);
  assert.deepEqual(await here.fact(page, 'wants a file').then((all) => all.map(({ cannot }) => cannot)), [undefined]);
  await page.reload();
  assert.deepEqual(await shapes(), [true, true]);
  assert.deepEqual(here.site.of(name, 'error'), []);
  await page.close();
});

test('the page kept the function from before', LIMIT, async () => {
  const name = here.name();
  const { one } = work(name);
  const page = await open(name);
  page.on('filechooser', (chooser) => chooser.setFiles(one));
  await page.locator('#kept').click();
  const [fact] = await here.fact(page, 'wants a file');
  assert.equal(fact!.cannot, true);
  // as the agent is told to do it
  await page.reload();
  await page.locator('#kept').click();
  await until('the page has it', async () => (await got(name)) === 'one.txt');
  await page.close();
});

test('the tab is let go, the page saves meanwhile, and the next script gets it', LIMIT, async () => {
  const { browser } = here.agent;
  const name = here.name();
  const page = await open(name);
  const tab = here.tabOf(page);
  const first = page.waitForEvent('download');
  await page.locator('#save').click();
  await textOf(await first);
  await page.evaluate(`addEventListener('storage', () => again().then(() => say('again')))`);
  await end(page);
  await browser.letGo(tab);
  const outside = await here.agent.test.outside.session(({ url }) => url.includes(name));
  await outside.run(`dispatchEvent(new Event('storage'))`);
  outside.close();
  await here.site.wait(name, 'again');
  await browser.connect(tab, 'agents');
  const second = page.waitForEvent('download');
  await here.windows.begin(tab, 'agents');
  assert.equal(await textOf(await second), 'saved again');
  await page.close();
});

test(
  'the browser cuts the connection: what the page saves later still comes, and its next document asks us',
  LIMIT,
  async () => {
    const name = here.name();
    const { one } = work(name);
    const page = await open(name);
    const first = page.waitForEvent('download');
    await page.locator('#save').click();
    await textOf(await first);
    const { events } = here.agent;
    const since = events.length;
    const outside = await here.agent.test.outside.session(({ url }) => url.includes(name));
    await outside.run(LURE);
    outside.close();
    await until('it is cut', () => events.slice(since).some(({ on }) => on === 'cut'));
    const second = page.waitForEvent('download');
    await page.evaluate('again()');
    assert.equal(await textOf(await second), 'saved again');
    const coming = page.waitForEvent('filechooser');
    await page.reload();
    await page.locator('#open').click();
    await (await coming).setFiles(one);
    await until('it has the file', () => here.site.of(name, 'got').length === 2);
    assert.deepEqual(await got(name), ['one.txt: content one']);
    await page.close();
  },
);

test('nothing is left in the storage of the site', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  const holds = (count: number): Promise<unknown> =>
    until(`it holds ${count}`, async () => ((await page.evaluate('inStorage()')) as string[]).length === count);
  // the page of the check before can still be leaving
  await holds(0);
  const first = page.waitForEvent('download');
  await page.locator('#save').click();
  await textOf(await first);
  await holds(1);
  await page.goto(address(name));
  await holds(0);
  await page.close();
});

test('a tab of the person: afterwards everything is as before', LIMIT, async () => {
  const { browser } = here.agent;
  const name = here.name();
  const { one } = work(name);
  const tab = await here.persons('form.html');
  await here.inExtension(`chrome.tabs.update(${tab}, { url: ${JSON.stringify(address(name))} })`);
  await here.site.wait(name, 'ready');
  const page = await browser.connect(tab, 'person' satisfies Owner);
  await here.windows.begin(tab, 'person');
  await page.locator('#old').click();
  await here.fact(page, 'wants a file');
  await goesOn(page);
  const saved = page.waitForEvent('download');
  await choose(page, 'edit', one);
  assert.equal(await textOf(await saved), 'changed by the page');
  await here.windows.end(tab);
  assert.deepEqual(await page.evaluate('Promise.all([isSame(), inStorage(), again().catch((error) => error.name)])'), [
    true,
    [],
    'InvalidStateError',
  ]);
  await browser.letGo(tab);
  await browser.close(tab);
});

test('when Chrome is killed with a copy open, only the copy has an expiration', LIMIT, async () => {
  const name = here.name();
  const page = await open(name);
  await page.evaluate(`navigator.storage.getDirectory().then(async root =>
    write(await root.getFileHandle('one.txt', { create: true }), 'the site'))`);
  await choose(page, 'open', work(name).one);
  assert.deepEqual(await got(name), ['one.txt: content one']);
  const expires = `navigator.storageBuckets.keys().then(async ([box]) =>
    box && (await navigator.storageBuckets.open(box)).expires())`;
  const deadline = await page.evaluate<number>(expires);
  assert.ok(deadline > Date.now() && deadline <= Date.now() + 180_000);
  const machine = here.agent.test;
  await machine.quit('killed');
  await machine.launch();
  here.agent = await takeOver(machine);
  const after = await here.agent.open(address(here.name()));
  assert.equal(await after.evaluate(expires), deadline);
  assert.equal(
    await after.evaluate(
      `navigator.storage.getDirectory().then(async root => text(await root.getFileHandle('one.txt')))`,
    ),
    'the site',
  );
  await after.close();
});
