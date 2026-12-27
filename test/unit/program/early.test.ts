// A window that is only there for a download, which was faster than the debugger. In browsers: test/system/files/whose.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TabEvent } from '../../../src/program/browser.ts';
import { Front } from '../../../src/program/front.ts';
import { Relay } from '../../../src/program/relay/relay.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';
import { browser } from './played.ts';

const URL = 'https://a.example/report';
const PAGE = 6;
const WINDOW = 7;

const opened = { on: 'popup', tab: WINDOW, opener: PAGE, url: URL, attached: true };
const refused = (disposition = 'attachment') => ({
  on: 'refused',
  tab: WINDOW,
  url: URL,
  error: 'net::ERR_ABORTED',
  answer: { status: 200, disposition, type: 'application/pdf' },
});
const word = {
  on: 'cdp',
  tab: WINDOW,
  method: 'Page.downloadWillBegin',
  params: { guid: 'g', url: URL, suggestedFilename: 'its own.pdf' },
};
const listed = (finalUrl = URL) => ({ on: 'download', created: true, item: { id: 1, url: URL, finalUrl } });

/** What the program hears of downloads, in this order, when the browser says this. */
async function heardOf(...all: JsonObject[]): Promise<string[]> {
  const { channel, say, settled } = browser();
  const heard: TabEvent[] = [];
  const hello = { profile: 'p', vivaldi: false, userAgent: 'u', extension: 'e', version: '0', front: true };
  const report = (event: TabEvent): void => void heard.push(event);
  new Relay(channel, hello, report, new Front(channel, hello, {}));
  all.forEach((is, at) => say({ event: at + 1, is }));
  await settled();
  return heard.flatMap((event) =>
    event.on === 'pageDownload' ? [`${event.tab}: ${event.name}`] : event.on === 'download' ? ['listed'] : [],
  );
}

test('the page never said it: the word comes from what else the browser says, before its list', async () => {
  for (const [disposition, name] of [
    ['attachment; filename="a \\"b\\".pdf"', 'a "b".pdf'],
    ['attachment; filename=plain.pdf; size=3', 'plain.pdf'],
    [`attachment; filename="old.pdf"; filename*=UTF-8''%C3%B1.pdf`, 'ñ.pdf'],
    ['attachment', 'report'],
  ] as const)
    assert.deepEqual(await heardOf(opened, refused(disposition), listed()), [`${WINDOW}: ${name}`, 'listed']);
});

test('the page said it: once is enough', async () => {
  assert.deepEqual(await heardOf(opened, refused(), word, listed()), [`${WINDOW}: its own.pdf`, 'listed']);
});

test('the download of somebody else stays theirs', async () => {
  const other = 'https://a.example/other';
  assert.deepEqual(await heardOf(opened, refused(), listed(other)), ['listed'], 'another address');
  assert.deepEqual(await heardOf(opened, listed()), ['listed'], 'the window has not gone there');
  assert.deepEqual(await heardOf(opened, refused(), { on: 'removed', tab: WINDOW }, listed()), ['listed'], 'closed');
  assert.deepEqual(await heardOf(opened, refused(), listed(), listed()), [`${WINDOW}: report`, 'listed', 'listed']);
});
