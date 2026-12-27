// What scripts do with Playwright's own functions for files.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { Page } from 'playwright-core';
import { until } from '../../harness/outside.ts';
import { hashOf } from './server.ts';
import { download, LIMIT, oneWorld, read } from './start.ts';

const here = oneWorld();
const contents: Readonly<Record<string, string | Buffer>> = {
  'a b.txt': 'first',
  "Übung 'x' (1).bin": Buffer.alloc(60_000_000, 7),
  'empty.txt': '',
  'My folder/one.txt': 'one',
  'My folder/.two': 'two',
  'My folder/deep/er/three.bin': Buffer.alloc(9_999, 3),
};
/** A folder with all of these, as an agent has it. */
function mine(): string {
  const folder = path.join(here.agent.test.home, 'of the agent');
  for (const [name, content] of Object.entries(contents)) {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), content);
  }
  return folder;
}

/** What the page says it was given by `act`. */
async function uploaded(page: Page, act: () => Promise<unknown>) {
  const before = here.server.uploads.length;
  await act();
  const upload = await until('the page has the files', () => here.server.uploads[before]);
  return upload.files;
}
const as = (name: string, folder = '') => ({
  name: path.posix.basename(name),
  path: folder && name,
  hash: hashOf(contents[name] ?? ''),
});

test('path, saveAs, url and the suggested name', LIMIT, async () => {
  const script = here.script();
  const name = here.name();
  const page = await script.open(name);
  const made = await download(page, '#same');
  assert.equal(made.suggestedFilename(), 'report.txt');
  assert.equal(made.url(), here.server.url('/same'));
  assert.equal(await made.failure(), null);
  const [content] = here.server.sent.get(name) ?? [];
  assert.equal(read(await made.path()), content);
  const saved = path.join(mine(), 'saved.txt');
  await made.saveAs(saved);
  assert.equal(read(saved), content);
  // the file that path() names has no name that says anything
  assert.equal(path.basename(await here.files.give(script, await made.path())), 'report.txt');
  assert.equal(path.basename(await here.files.give(script, saved)), 'saved.txt');
});

test('cancel ends it in the browser too', LIMIT, async () => {
  const script = here.script();
  const page = await script.open(here.name());
  const made = await download(page, '#drip');
  await made.cancel();
  assert.equal(await made.failure(), 'canceled');
  const items = `chrome.downloads.search({ orderBy: ['-startTime'], limit: 1 }).then(([{ state, error }]) => state + ' ' + error)`;
  assert.equal(await here.inExtension(items), 'interrupted USER_CANCELED');
  await made.cancel();
  await here.files.over(script);
  assert.deepEqual(script.facts, []);
});

test('files go into a page by path, from memory and through its chooser', LIMIT, async () => {
  const page = await here.script().open(here.name());
  const folder = mine();
  const at = (name: string) => path.join(folder, name);
  const three = ['a b.txt', "Übung 'x' (1).bin", 'empty.txt'];
  assert.deepEqual(
    await uploaded(page, () => page.setInputFiles('#many', three.map(at))),
    three.map((name) => as(name)),
  );
  const memory = { name: 'm.txt', mimeType: 'text/plain', buffer: Buffer.from('from memory') };
  assert.deepEqual(await uploaded(page, () => page.setInputFiles('#one', memory)), [
    { name: 'm.txt', path: '', hash: hashOf('from memory') },
  ]);
  const chosen = await uploaded(page, async () => {
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#one')]);
    await chooser.setFiles(at('a b.txt'));
  });
  assert.deepEqual(chosen, [as('a b.txt')]);
  assert.deepEqual(await uploaded(page, () => page.setInputFiles('#one', [])), []);
  await assert.rejects(page.setInputFiles('#one', at('missing')), /ENOENT/);
});

test('a folder goes into a page with the paths in it, and the page’s server gets them too', LIMIT, async () => {
  const page = await here.script().open(here.name(), true);
  const inFolder = ['My folder/.two', 'My folder/deep/er/three.bin', 'My folder/one.txt'];
  const frame = page.frameLocator('#other');
  const folder = path.join(mine(), 'My folder');
  for (const field of [page.locator('#folder'), frame.locator('#folder')]) {
    const files = await uploaded(page, () => field.setInputFiles(folder));
    assert.deepEqual(
      files,
      inFolder.map((name) => as(name, 'My folder')),
    );
  }
  // what the page keeps does not depend on when the browser clears its memory
  const outside = await here.agent.test.outside.session(({ url }) => url === page.url());
  await outside.send('HeapProfiler.collectGarbage');
  outside.close();
  const kept = () =>
    page.evaluate(() =>
      [...document.querySelector<HTMLInputElement>('#folder')!.files!].map((file) => file.webkitRelativePath),
    );
  assert.deepEqual(await kept(), inFolder);
  await page.click('#send');
  const received = await until('the form arrived', () => here.server.received.at(-1));
  assert.deepEqual(received.filter(Boolean), inFolder);
});
