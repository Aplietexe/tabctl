import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import { hashOf } from './server.ts';
import { completeIn, download, LIMIT, oneWorld, read } from './start.ts';

const here = oneWorld();

for (const [selector, what] of [
  ['#cut', 'that said how much would come'],
  ['#cut-open', 'that did not say how much would come'],
  ['#cut-zip', 'that sent it packed'],
] as const)
  test(`a server ${what} breaks off in the middle: never called whole`, LIMIT, async () => {
    const script = here.script();
    const page = await script.open(here.name());
    const made = await download(page, selector);
    await assert.rejects(here.files.give(script, made), /"cut\.zip" did not arrive whole/);
    assert.equal(await made.failure(), 'canceled');
    await assert.rejects(made.path());
    assert.match(script.said(), /did not arrive whole, .*(connection broke|less than it had announced|server refused)/);
    await here.files.over(script);
    assert.deepEqual(
      here.ours().filter((file) => read(file).startsWith('ccc')),
      [],
    );
  });

test('60 MB arrive whole', LIMIT, async () => {
  const script = here.script();
  const page = await script.open(here.name());
  const file = await here.files.give(script, await download(page, '#big'));
  assert.equal(hashOf(readFileSync(file)), hashOf(here.server.big));
  assert.deepEqual(script.facts, []);
});

test('a slow one is waited for', LIMIT, async () => {
  const script = here.script();
  const page = await script.open(here.name());
  const file = await here.files.give(script, await download(page, '#drip'));
  assert.equal(read(file), Array.from({ length: 8 }, (_, i) => String(i).repeat(10_000)).join(''));
});

test(
  'a script that ends while its file is coming: nothing half finished of ours, and the person’s folder gets it',
  LIMIT,
  async () => {
    const script = here.script();
    const page = await script.open(here.name());
    const before = [...here.ours(), ...here.saved()];
    const giving = here.files.give(script, await download(page, '#drip'));
    await here.files.over(script);
    await assert.rejects(giving);
    assert.match(script.said(), /still coming when your script ended/);
    assert.deepEqual(
      here.ours(),
      before.filter((file) => here.ours().includes(file)),
    );
    const whole = await completeIn(here, /^0{10000}1{10000}.*7{10000}$/);
    assert.ok(!before.includes(whole) || read(whole).length === 80_000);
  },
);

test('a stopped script does not wait', LIMIT, async () => {
  const script = here.script();
  const page = await script.open(here.name());
  const giving = here.files.give(script, await download(page, '#drip'));
  script.stop();
  await assert.rejects(giving, /stopped/);
  await here.files.over(script);
});

test('what the browser holds back: the reason, and the way around it works', LIMIT, async () => {
  const script = here.script();
  const page = await script.open(here.name());
  await assert.rejects(here.files.give(script, await download(page, '#crx')), /did not arrive whole/);
  const said = script.said();
  assert.match(said, /The browser holds back the download "tool\.crx" .* as dangerous, with the reason "file"/);
  const url = /context\.request\.get\("([^"]+)"\)/.exec(said)?.[1] ?? '';
  const { context } = here.agent.browser;
  assert.equal((await (await context.request.get(url)).body()).toString(), 'not an extension');
});

test('an address that has no file is no download, and the script does not hear of one', LIMIT, async () => {
  const script = here.script();
  const page = await script.open(here.name());
  await page.click('#gone');
  await until('the server was asked', () => here.server.requests.includes('/gone'));
  await until('the browser gave up', () =>
    here.agent.events.some((event) => event.on === 'refused' && event.url.endsWith('/gone')),
  );
  await here.files.over(script);
  assert.deepEqual(script.facts, []);
});

test('a script downloads through the browser itself, and gives the file by its path at once', LIMIT, async () => {
  const script = here.script();
  await script.open(here.name());
  const { browser } = here.agent;
  const id = await browser.call('api', { name: 'downloads.download', args: [{ url: here.server.url('/drip') }] });
  const filename = await until('it has a name', async () => {
    const [item] = (await browser.call('api', { name: 'downloads.search', args: [{ id }] })) as { filename: string }[];
    // empty for a moment
    return item?.filename || null;
  });
  assert.equal(read(await here.files.give(script, filename)).length, 80_000);
});

test('from an address without https: it arrives, or the script hears why not', LIMIT, async () => {
  const script = here.script();
  const page = await script.open(here.name());
  const plain = here.server.url('/same', 'plain.test');
  const [made] = await Promise.all([
    page.waitForEvent('download', { timeout: IS_SLOW ? 20_000 : 3_000 }).catch(() => undefined),
    page.goto(here.server.url('/page?page=plain', 'plain.test')).then(() => page.click('#same')),
  ]);
  if (made) assert.match(read(await here.files.give(script, made)), /^file \d+ for plain$/);
  await here.files.over(script);
  if (!made)
    assert.match(script.said(), new RegExp(`had not started when your script ended: ${plain}\\. Vivaldi asks`));
});

const DISK = { ...LIMIT, skip: !canMount() && 'Only a Linux where sudo asks nothing can put a small disk there.' };
test('a full disk: the reason, and nothing half finished', DISK, async () => {
  const { home } = here.agent.test;
  const full = async (folder: string, reason: RegExp) => {
    const at = path.join(home, folder);
    execFileSync('sudo', ['-n', 'mount', '-t', 'tmpfs', '-o', 'size=5m,mode=777', 'tmpfs', at]);
    try {
      const script = here.script();
      const page = await script.open(here.name());
      await assert.rejects(here.files.give(script, await download(page, '#big')), /did not arrive whole/);
      assert.match(script.said(), reason);
      assert.deepEqual(readdirSync(at), []);
    } finally {
      execFileSync('sudo', ['-n', 'umount', '--lazy', at]);
    }
  };
  await full(
    'coming',
    /the browser has it, but it could not be copied for you: "the disk of the browser's computer is full"/,
  );
  await full('downloads', /the disk of the browser's computer is full \("FILE_NO_SPACE"\)/);
});

/** A small disk of its own takes the rights that a VM gives. */
function canMount(): boolean {
  return process.platform === 'linux' && spawnSync('sudo', ['-n', 'true']).status === 0;
}
