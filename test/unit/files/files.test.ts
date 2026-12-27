import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import type { Answer } from '../../../src/shared/channel.ts';
import type { Write } from '../../../src/program/seams.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { until } from '../../harness/outside.ts';
import { about, read, StandIn, told, type TestScript } from './stand-in.ts';

const URL = 'https://a.example/report';
const inFolder = (script: TestScript): string[] => (existsSync(script.folder) ? readdirSync(script.folder) : []);

test('scripts and the person download the same address at once: each script gets its own, and the person’s stays theirs', async (t) => {
  const browser = new StandIn(t);
  const [one, two] = [browser.script(1), browser.script(2)];
  const first = browser.begin(1, URL);
  const persons = browser.list(URL);
  const announced = browser.announce(2, URL);
  // told late, so it comes between the page's word and the list's
  browser.complete(persons, 'of the person');
  const second = { download: announced, id: browser.list(URL) };
  // they end in another order than they began
  browser.complete(second.id, 'of two');
  browser.complete(first.id, 'of one');
  assert.equal(read(await browser.files.give(one, first.download)), 'of one');
  assert.equal(read(await browser.files.give(two, second.download)), 'of two');
  assert.deepEqual(
    browser.ours().filter((file) => read(file) === 'of the person'),
    [],
  );
  assert.deepEqual([...one.facts, ...two.facts], []);
});

test('a download that no page of a script announced is not looked at', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  browser.complete(browser.list(URL), 'of the person');
  // a page of the person's that is still connected: announced, and nobody uses the tab
  browser.complete(browser.begin(99, URL).id, 'of the person');
  const { id, download } = browser.begin(1, URL);
  browser.complete(id, 'of the script');
  assert.equal(read(await browser.files.give(script, download)), 'of the script');
  await browser.files.over(script);
  assert.deepEqual(browser.told, [`${guid(download)} in 1`, `${guid(download)} complete`]);
  assert.deepEqual(script.facts, []);
});

const guid = (download: object): string => ('guid' in download ? String(download.guid) : '');

test('what cannot be told apart goes to nobody, and the script hears of it', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const lost = browser.announce(1, URL);
  browser.complete(browser.list('https://b.example/other'), 'of somebody');
  await assert.rejects(browser.files.give(script, lost), /did not arrive whole/);
  assert.deepEqual(about(script), ['unknown']);
  // the list had it before the page's word came, so it can be the person's, and says nothing about another
  browser.complete(browser.list(URL), 'of somebody');
  await assert.rejects(browser.files.give(script, browser.announce(1, URL)), /did not arrive whole/);
  assert.deepEqual(about(script), ['unknown', 'unknown']);
  assert.deepEqual(browser.ours(), []);
});

test('a window for a download, and the list has the address without a word of any page: the person’s, or nobody can tell', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const opens = (tab: number) =>
    browser.say({ on: 'popup', tab: tab as TabId, opener: 1 as TabId, url: URL, attached: true });
  opens(5);
  browser.complete(browser.list(URL), 'of the person');
  // the window's own comes after all
  const { id, download } = browser.begin(5, URL);
  browser.complete(id, 'of the script');
  assert.equal(read(await browser.files.give(script, download)), 'of the script');
  opens(6);
  browser.complete(browser.list(URL), 'of somebody');
  await browser.files.over(script);
  assert.deepEqual(about(script), ['unknown']);
  assert.ok(browser.ours().every((file) => read(file) === 'of the script'));
});

test('a download in a window that never showed a page belongs to the page that opened it', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const opens = (tab: number, opener: number) =>
    browser.say({ on: 'popup', tab: tab as TabId, opener: opener as TabId, url: URL, attached: true });
  opens(5, 1);
  const { id, download } = browser.begin(5, URL);
  browser.say({ on: 'removed', tab: 5 as TabId });
  browser.complete(id, 'whole');
  assert.equal(read(await browser.files.give(script, download)), 'whole');
  // this one shows a page first, so it is a page of its own
  opens(6, 1);
  browser.users.set(6 as TabId, script);
  browser.say({ on: 'went', tab: 6 as TabId, url: 'https://a.example/page' });
  const own = browser.begin(6, URL);
  const announced = browser.told.filter((line) => line.includes(' in '));
  assert.deepEqual(announced, [`${guid(download)} in 1`, `${guid(own.download)} in 6`]);
});

test('a file with the whole content in its address is recognised by the part that the list keeps', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const url = `data:text/plain,${'x'.repeat(50_000)}`;
  const download = browser.announce(1, url);
  browser.complete(browser.list(url.slice(0, 8_192)), 'whole');
  assert.equal(read(await browser.files.give(script, download)), 'whole');
});

test('give waits until the file is there', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const { id, download } = browser.begin(1, URL);
  let there = false;
  const giving = browser.files.give(script, download).then((file) => ((there = true), file));
  browser.change(id, { bytesReceived: 3, totalBytes: 5 });
  await new Promise((next) => setTimeout(next, 50));
  assert.equal(there, false);
  browser.complete(id, 'whole');
  assert.equal(read(await giving), 'whole');
});

test('the browser says complete and the file is not: it is not handed over', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const short = browser.begin(1, URL);
  browser.complete(short.id, 'cut', { fileSize: 5_000 });
  await assert.rejects(browser.files.give(script, short.download), /"report\.txt" did not arrive whole/);
  const gone = browser.begin(1, URL);
  browser.change(gone.id, { state: 'complete', fileSize: 5 });
  await assert.rejects(browser.files.give(script, gone.download), /did not arrive whole/);
  assert.match(about(script)[0] ?? '', /not copied.*saved 5000 bytes, and it has 3 now/);
  assert.match(about(script)[1] ?? '', /not copied.*not where it was/);
  assert.deepEqual(browser.ours(), []);
  assert.deepEqual(
    browser.told.filter((line) => line.endsWith(' complete') && !line.endsWith('not complete')),
    [],
  );
});

test('a download that broke off is not handed over, also when something is in the file', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const { id, download } = browser.begin(1, URL);
  writeFileSync(browser.savedAt(id), 'half');
  browser.change(id, { state: 'interrupted', error: 'NETWORK_FAILED' });
  await assert.rejects(browser.files.give(script, download), /did not arrive whole/);
  // the person goes on with it by hand: too late for the script
  browser.complete(id, 'whole');
  await assert.rejects(browser.files.give(script, download), /did not arrive whole/);
  assert.deepEqual(about(script), ['not whole: {"is":"broke off","error":"NETWORK_FAILED"}']);
  assert.deepEqual(browser.ours(), []);
});

test('the end is noticed also when the browser does not tell of it', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const { id, download } = browser.begin(1, URL);
  writeFileSync(browser.savedAt(id), 'whole');
  browser.change(id, { state: 'complete', fileSize: 5 }, false);
  assert.equal(read(await browser.files.give(script, download)), 'whole');
});

test('a file that the browser looks at for a moment is not held back, one that it keeps is', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const looked = browser.begin(1, URL);
  browser.change(looked.id, { danger: 'file', bytesReceived: 5, totalBytes: 5 });
  browser.complete(looked.id, 'whole', { danger: 'accepted' });
  assert.equal(read(await browser.files.give(script, looked.download)), 'whole');
  assert.deepEqual(script.facts, []);

  const kept = browser.begin(1, URL, 'tool.exe');
  browser.change(kept.id, { danger: 'host' });
  await assert.rejects(browser.files.give(script, kept.download), /did not arrive whole/);
  assert.deepEqual(held(script), [{ name: 'tool.exe', danger: 'host', url: URL }]);

  // Chrome calls this one safe, has all of it and never hands it out
  const plain = 'http://a.example/setup.exe';
  const insecure = browser.begin(1, plain, 'setup.exe');
  browser.change(insecure.id, { bytesReceived: 5, totalBytes: 5 });
  await assert.rejects(browser.files.give(script, insecure.download), /did not arrive whole/);
  assert.match(held(script)[1]?.danger ?? '', /not secure/);
});

test('a file without https that Chrome does not even begin is refused, not cancelled', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  for (const [url, name] of [
    ['http://a.example/setup.exe', ''],
    [URL, ''],
    ['http://a.example/setup.exe', undefined],
  ] as const) {
    const download = browser.announce(1, url);
    const id = browser.list(url, name === undefined ? {} : { filename: name });
    browser.change(id, { state: 'interrupted', error: 'USER_CANCELED' });
    await assert.rejects(browser.files.give(script, download), /did not arrive whole/);
  }
  assert.deepEqual(about(script), [
    'not whole: {"is":"not secure"}',
    'not whole: {"is":"broke off","error":"USER_CANCELED"}',
    'not whole: {"is":"broke off","error":"USER_CANCELED"}',
  ]);
});

const held = (script: TestScript) =>
  script.facts.flatMap((fact) =>
    fact.is === 'download held back' ? [{ name: fact.name, danger: fact.danger, url: fact.url }] : [],
  );

test('the browser asks the person where to save it: the script does not wait for that', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const download = browser.announce(1, URL);
  browser.list(URL, { filename: '', bytesReceived: 5, totalBytes: 5 });
  await assert.rejects(browser.files.give(script, download), /did not arrive whole/);
  assert.deepEqual(about(script), ['not whole: {"is":"asks where"}']);
});

test('a script that ends first: nothing half finished stays, nothing comes later, and it hears of all of them', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const coming = browser.begin(1, URL);
  const copied = browser.begin(1, URL, 'big.bin');
  const refused = assert.rejects(browser.files.give(script, coming.download));
  browser.complete(copied.id, 'x'.repeat(50_000_000));
  await until('the copy begins', () => browser.ours().some((file) => file.endsWith('.part')));
  await browser.files.over(script);
  assert.deepEqual(browser.ours(), []);
  await refused;
  browser.complete(coming.id, 'late');
  browser.begin(1, URL);
  await new Promise((next) => setTimeout(next, 100));
  assert.deepEqual(browser.ours(), []);
  assert.deepEqual(about(script).slice(0, 2), ['not whole: {"is":"still coming"}', 'not whole: {"is":"still coming"}']);
  assert.equal(read(browser.savedAt(coming.id)), 'late', 'the person’s folder has it');
  await assert.rejects(browser.files.give(script, coming.download), /over/);
});

test('a stopped script does not wait any longer', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const { download } = browser.begin(1, URL);
  const giving = browser.files.give(script, download);
  script.stop();
  await assert.rejects(giving, /stopped/);
  await assert.rejects(browser.files.give(script, browser.begin(1, URL).download), /stopped/);
});

test('what was downloaded and not given is named with where it is', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const { id } = browser.begin(1, URL);
  browser.complete(id, 'whole');
  await until('the copy', () => browser.told.some((line) => line.endsWith(' complete')));
  await browser.files.over(script);
  const [fact] = script.facts;
  assert.ok(fact?.about === 'file' && fact.is === 'not given');
  assert.equal(fact.path, browser.savedAt(id));
});

test('a file that a page saved without the browser is a download like any other', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const save = (name: string, write: Write) => browser.files.saved(1 as TabId, { url: URL, name }, write);
  await save('note.txt', (to) => writeFile(to, 'from the page'));
  await save('half.txt', () => Promise.reject(Error('the page is gone')));
  assert.match(about(script).join(), /^not whole: .*the page is gone[^,]*$/);
  const [whole, half] = browser.told.filter((line) => line.includes(' in 1')).map((line) => line.split(' ')[0]);
  assert.equal(read(await browser.files.give(script, { guid: whole } as never)), 'from the page');
  await assert.rejects(browser.files.give(script, { guid: half } as never), /did not arrive whole/);
  await browser.files.over(script);
  await browser.files.saved(1 as TabId, { url: URL, name: 'late.txt' }, () => assert.fail('nobody is there'));
  assert.equal(about(script).length, 1);
});

test('downloads that the browser dropped are named', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const from = { session: null, world: 1 };
  const ask = (url: string) => browser.say({ on: 'said', tab: 1 as TabId, what: 'download', more: url, from });
  for (let i = 0; i < 14; i += 1) ask(`${URL}?${i % 13}`);
  for (let i = 0; i < 10; i += 1) browser.complete(browser.begin(1, `${URL}?${i}`).id, `${i}`);
  // sent on by the server: the page asked for the first address, and the download has the last
  ask(`${URL}/latest`);
  const sentOn = browser.announce(1, `${URL}/v2`);
  browser.complete(browser.list(`${URL}/latest`, { finalUrl: `${URL}/v2` }), 'latest');
  assert.equal(read(await browser.files.give(script, sentOn)), 'latest');
  await browser.files.over(script);
  const missing = script.facts.flatMap((fact) => (fact.is === 'not started' ? fact.urls : []));
  assert.deepEqual(missing.toSorted(), [`${URL}?0`, `${URL}?10`, `${URL}?11`, `${URL}?12`]);
});

test('download.cancel() ends it in the browser too, and is no surprise worth telling', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const { id, download } = browser.begin(1, URL);
  browser.say({ on: 'cancelDownload', guid: guid(download) });
  await assert.rejects(browser.files.give(script, download), /did not arrive whole/);
  // before the browser's list has it
  const early = browser.announce(1, URL);
  browser.say({ on: 'cancelDownload', guid: guid(early) });
  const later = browser.list(URL);
  await until('the second to be cancelled', () => browser.cancelled.length === 2);
  assert.deepEqual(browser.cancelled, [id, later]);
  assert.deepEqual(script.facts, []);
});

test('two files of the same name are both there, and one that is given twice is there once', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const all = Array.from({ length: 8 }, () => browser.begin(1, URL));
  for (const [i, { id }] of all.entries()) browser.complete(id, `content ${i}`);
  const given = await Promise.all(all.map(({ download }) => browser.files.give(script, download)));
  assert.deepEqual(
    given.map(read),
    all.map((_, i) => `content ${i}`),
  );
  assert.deepEqual(inFolder(script).toSorted()[0], 'report (2).txt');
  const [first] = all;
  assert.equal(first && (await browser.files.give(script, first.download)), given[0]);
  assert.equal(inFolder(script).length, 8);
});

test('a file by its path', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const file = path.join(browser.saved, 'notes.txt');
  writeFileSync(file, 'notes');
  const given = await browser.files.give(script, file);
  assert.equal(given, path.join(script.folder, 'notes.txt'));
  assert.equal(read(given), 'notes');
  assert.equal(await browser.files.give(script, given), given, 'what is there already stays where it is');
  mkdirSync(path.join(browser.saved, 'folder'));
  await assert.rejects(browser.files.give(script, path.join(browser.saved, 'folder')), /it is a folder/);
  await assert.rejects(browser.files.give(script, path.join(browser.saved, 'none')), /not where it was/);
  await assert.rejects(browser.files.give(script, ''), /takes a download/);
  await assert.rejects(browser.files.give(script, undefined as unknown as string), /takes a download/);
  assert.deepEqual(inFolder(script), ['notes.txt']);
});

test('the path of a download that is still coming: it waits for the whole file, and refuses what broke off', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  // a script started it with chrome('downloads.download'), so no page announced it
  const id = browser.list(URL);
  writeFileSync(browser.savedAt(id), '');
  const giving = browser.files.give(script, browser.savedAt(id));
  await new Promise((next) => setTimeout(next, 50));
  browser.complete(id, 'whole');
  assert.equal(read(await giving), 'whole');
  const broken = browser.list(URL);
  writeFileSync(browser.savedAt(broken), 'half');
  browser.change(broken, { state: 'interrupted', error: 'NETWORK_FAILED' });
  await assert.rejects(browser.files.give(script, browser.savedAt(broken)), /did not arrive whole: NETWORK_FAILED/);
});

test('the path that download.path() names is the download', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const { id, download } = browser.begin(1, URL);
  browser.complete(id, 'whole');
  const given = await browser.files.give(script, download);
  assert.equal(await browser.files.give(script, path.join(browser.downloads, guid(download))), given);
});

test('one script does not get the download of another', async (t) => {
  const browser = new StandIn(t);
  const [own, other] = [browser.script(1), browser.script(2)];
  const { id, download } = browser.begin(1, URL);
  browser.complete(id, 'whole');
  await assert.rejects(browser.files.give(other, download), /a download of this script/);
  assert.equal(read(await browser.files.give(own, download)), 'whole');
});

test('the browser is gone in the middle: nobody waits for ever', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const { id, download } = browser.begin(1, URL);
  browser.change(id, { id: -1 }, false);
  await assert.rejects(browser.files.give(script, download), /did not arrive whole/);
  await told(script, /unknown/);
});

test('a copy that a program left behind is gone a day later, and one of today stays', async (t) => {
  const browser = new StandIn(t, { leftBehind: { old: 25, new: 23 } });
  const there = (): string[] => browser.ours().map((file) => path.basename(file));
  assert.ok(there().includes('new'));
  await until('the old copy to go', () => !there().includes('old'));
  assert.deepEqual(there(), ['new']);
});

test('a script that ends in the moment after its page asked for a file still hears that nothing began', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const answer = Promise.withResolvers<{ status(): number; headers(): Record<string, string> }>();
  browser.breakOff(1, URL, answer.promise);
  const over = browser.files.over(script);
  setTimeout(() => answer.resolve({ status: () => 200, headers: () => ({ 'content-disposition': 'attachment' }) }), 50);
  await over;
  assert.deepEqual(about(script), ['not started']);
});

test('an answer that never comes does not keep a script', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  browser.breakOff(1, URL, new Promise(() => {}));
  await browser.files.over(script);
  assert.deepEqual(script.facts, []);
});

test('a window that was opened for a download and that only the browser itself tells of', async (t) => {
  const browser = new StandIn(t);
  const script = browser.script(1);
  const FILE = { status: 200, disposition: 'Attachment; filename="report.pdf"', type: 'application/pdf' };
  const refused = (tab: number, url: string, more: Partial<Answer> = {}, error = 'net::ERR_ABORTED'): void => {
    browser.say({ on: 'popup', tab: tab as TabId, opener: 1 as TabId, url, attached: true });
    browser.say({ on: 'refused', tab: tab as TabId, url, error, answer: { ...FILE, ...more } });
    browser.say({ on: 'removed', tab: tab as TabId });
  };
  refused(5, URL);
  // Playwright can have seen it too
  browser.breakOff(
    1,
    URL,
    Promise.resolve({ status: () => 200, headers: () => ({ 'content-type': 'application/zip' }) }),
  );
  refused(6, 'https://a.example/no-name', { disposition: '', type: 'application/octet-stream' });
  // none of these is a file that the browser would like to save
  refused(7, 'https://a.example/error', { status: 404 });
  refused(8, 'https://a.example/stopped', { disposition: 'inline', type: 'text/html; charset=utf-8' });
  refused(9, 'https://a.example/nothing', { status: 204, disposition: '', type: '' });
  refused(10, 'https://a.example/blocked', {}, 'net::ERR_BLOCKED_BY_CLIENT');
  browser.say({
    on: 'refused',
    tab: 11 as TabId,
    url: 'https://a.example/of-the-person',
    error: 'net::ERR_ABORTED',
    answer: FILE,
  });
  await browser.files.over(script);
  const facts = script.facts.map((fact) => ('urls' in fact ? [fact.is, fact.urls] : fact));
  assert.deepEqual(facts, [['not started', [URL, 'https://a.example/no-name']]]);
});
