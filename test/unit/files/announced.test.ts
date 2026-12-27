import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { TabEvent } from '../../../src/program/browser.ts';
import { Channel } from '../../../src/program/channel.ts';
import { Frames, frame } from '../../../src/program/framing.ts';
import { Front } from '../../../src/program/front.ts';
import { Relay } from '../../../src/program/relay/relay.ts';
import type { Json, ToExtension } from '../../../src/shared/channel.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { until } from '../../harness/outside.ts';

test('the page’s word for a download counts also while its tab is still being connected', async () => {
  const fromBrowser = new PassThrough();
  const toBrowser = new PassThrough();
  const channel = new Channel(fromBrowser, toBrowser, () => {});
  const asked: ToExtension[] = [];
  const frames = new Frames();
  toBrowser.on('data', (piece: Buffer) => asked.push(...frames.push(piece).map((text) => JSON.parse(text))));
  const say = (message: Json) => fromBrowser.write(frame(JSON.stringify(message)));
  const heard: TabEvent[] = [];
  const hello = { profile: 'p', vivaldi: false, userAgent: 'u', extension: 'e', version: '0', front: true };
  const relay = new Relay(channel, hello, (event) => heard.push(event), new Front(channel, hello, {}));
  const tab = 7 as TabId;
  const opening = relay.openTab(tab, 'agents');
  const file = { guid: 'g', url: 'https://a.example/report', suggestedFilename: 'report.pdf' };
  say({ event: 1, is: { on: 'cdp', tab, method: 'Page.downloadWillBegin', params: file } });
  await until('the event', () => heard.length === 1);
  assert.deepEqual(heard, [{ on: 'pageDownload', tab, guid: 'g', url: file.url, name: 'report.pdf' }]);
  const connecting = await until('the request to connect', () =>
    asked.find((one) => 'op' in one && one.op === 'attach'),
  );
  say({ reply: 'id' in connecting ? connecting.id : 0, result: { target: 't' } });
  await opening;
});
