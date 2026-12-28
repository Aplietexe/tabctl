// What becomes known of a window before Playwright knows its page waits for that. In browsers: test/end-to-end/answers/requests.ts
// and dialogs/past-warnings.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Front } from '../../../src/program/front.ts';
import { EarlyRequests } from '../../../src/program/relay/early-requests.ts';
import { Relay } from '../../../src/program/relay/relay.ts';
import type { TabId } from '../../../src/shared/names.ts';
import { until } from '../../harness/outside.ts';
import { browser } from './played.ts';

const WINDOW = 7 as TabId;
const says = (method: string, params = {}) => ({ child: null, method: `Network.${method}`, params });

test('Playwright gets what a window sent once it knows the page, in order and without the page', () => {
  const early = new EarlyRequests();
  assert.equal(early.hear(WINDOW, says('requestWillBeSent')), false, 'no window that a page opened');
  early.opened(WINDOW);
  const page = { requestId: 'page' };
  const all = [
    says('requestWillBeSent', { ...page, type: 'Document' }),
    says('requestWillBeSent', { requestId: 'save', type: 'Fetch' }),
    says('loadingFinished', page),
    says('responseReceived', { requestId: 'save' }),
  ];
  assert.ok(all.every((one) => early.hear(WINDOW, one)));
  assert.equal(early.hear(WINDOW, { ...says(''), method: 'Page.frameNavigated' }), false);
  assert.deepEqual(early.known(WINDOW), [
    says('requestWillBeSent', { requestId: 'save', type: 'Fetch' }),
    says('responseReceived', { requestId: 'save' }),
  ]);
  assert.equal(early.hear(WINDOW, says('requestWillBeSent')), false, 'from then on it hears them itself');
  assert.deepEqual(early.known(WINDOW), []);
});

/** A window that a page opened, on its way to being connected. */
async function opening(late = false) {
  const played = browser();
  const { channel, heard, say, settled } = played;
  const reported: string[] = [];
  const relay = new Relay(channel, 'u', ({ on }) => void reported.push(on), new Front(channel, {}));
  const announce = async () => {
    say({ event: 1, is: { on: 'popup', tab: WINDOW, opener: 6, url: 'https://a.example/', attached: true } });
    await settled();
    const probe = heard.find((one) => 'op' in one && one.give['method'] === 'Performance.getMetrics');
    if (probe && 'id' in probe) say({ reply: probe.id, result: {} });
  };
  if (!late) await announce();
  const connecting = relay.openTab(WINDOW, 'agents');
  const attach = await until('the request to connect', () => heard.find((one) => 'op' in one && one.op === 'attach'));
  const connected = async () => {
    say({ reply: 'id' in attach ? attach.id : 0, result: { target: 'main' } });
    await connecting;
  };
  return { ...played, relay, reported, connected, announce };
}

test('of a window that is connected Playwright hears nothing of requests before it knows the page', async () => {
  const { relay, say, settled, connected, reported } = await opening();
  const told: unknown[] = [];
  relay.onmessage = (message) => {
    if ('method' in message && String(message.method).startsWith('Network.')) told.push(message.method);
  };
  const sends = (event: number, requestId: string) =>
    say({ event, is: { on: 'cdp', tab: WINDOW, method: 'Network.requestWillBeSent', params: { requestId } } });
  const ends = (event: number) =>
    say({ event, is: { on: 'came', tab: WINDOW, method: 'POST', url: 'https://a.example/save', at: 1 } });
  sends(2, 'early');
  ends(3);
  await connected();
  await settled();
  assert.deepEqual(told, []);
  assert.deepEqual(reported, ['popup']);
  relay.known(WINDOW);
  assert.deepEqual(told, ['Network.requestWillBeSent']);
  assert.deepEqual(reported, ['popup', 'came']);
  sends(4, 'later');
  ends(5);
  await settled();
  assert.equal(told.length, 2);
  assert.deepEqual(reported, ['popup', 'came', 'came']);
});

test('the browser warns of the page of a window while that is still being connected: the tab is sent back all the same', async () => {
  const { say, settled, reported, connected } = await opening();
  const error = 'net::ERR_CERT_AUTHORITY_INVALID';
  say({ event: 2, is: { on: 'refused', tab: WINDOW, url: 'https://a.example/', error } });
  await settled();
  assert.deepEqual(reported, ['popup', 'refused']);
  await connected();
  await until('the warning to be told', () => reported.includes('warned'));
});

test('a window found by number before its announcement delivers replies once Playwright knows it', async () => {
  for (const known of [false, true]) {
    const { relay, say, settled, connected, reported, announce } = await opening(true);
    await connected();
    if (known) relay.known(WINDOW);
    await announce();
    say({ event: 2, is: { on: 'came', tab: WINDOW, method: 'POST', url: 'https://a.example/save', at: 1 } });
    await settled();
    if (!known) {
      assert.deepEqual(reported, ['popup']);
      relay.known(WINDOW);
    }
    say({ event: 3, is: { on: 'cdp', tab: WINDOW, method: 'Page.javascriptDialogClosed', params: { result: false } } });
    await settled();
    assert.deepEqual(reported, ['popup', 'came']);
  }
});

test('closing a popup while it connects does not navigate its page', async () => {
  const { relay, heard, say, connected } = await opening();
  await connected();
  const closing = relay.closeTab(WINDOW);
  const command = await until('the window to be closed', () =>
    heard.find((one) => 'op' in one && (one.op === 'close' || one.give['method'] === 'Page.navigate')),
  );
  assert.ok('op' in command);
  assert.equal(command.op, 'close');
  say({ reply: command.id, result: null });
  await closing;
});
