// What the page of a new window sends before the debugger is there. The browser here only plays its part.
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

type Listener = (told: object) => void;
type Event = 'onBeforeRequest' | 'onResponseStarted' | 'onCompleted' | 'onErrorOccurred';
const listeners = new Map<string, Listener>();
const event = (name: string) => ({ addListener: (listener: Listener) => void listeners.set(name, listener) });
interface Said {
  readonly is: { readonly method: string; readonly params: { readonly requestId: string } };
}
let said: Said[] = [];
const postMessage = (one: Said | { readonly ping: number }) => 'is' in one && said.push(one);
const port = { postMessage, onMessage: event(''), onDisconnect: event('') };
Object.assign(globalThis, {
  chrome: {
    webRequest: new Proxy({}, { get: (_, name) => event(String(name)) }),
    runtime: { connectNative: () => port, getURL: String },
    windows: {},
  },
});
mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
// By name: the compiler knows the browser's functions only in the extension.
const load = (file: string): Promise<unknown> => import(new URL(`../../../extension/${file}`, import.meta.url).href);
((await load('port.ts')) as { start(ops: unknown, onEnd: () => void): void }).start(null, () => {});
const requests = (await load('requests.ts')) as {
  listen: () => void;
  opened: (tab: number) => (frame: string | undefined) => void;
  hears: (tab: number, params: object) => void;
};
requests.listen();

const TAB = 7;
const about = (requestId: string) => ({ requestId, url: 'https://a.example/seen', method: 'POST', timeStamp: 1e12 });
const happens = (name: Event, id: string, more: object = {}): void =>
  listeners.get(name)?.({ ...about(id), tabId: TAB, type: 'xmlhttprequest', ...more });
const heard = () => said.splice(0).map(({ is }) => `${is.params.requestId} ${is.method.replace('Network.', '')}`);

beforeEach(() => void (said = []));

test('what a window sends before the debugger is there is told once the program knows of the window, and to its end', () => {
  const connected = requests.opened(TAB);
  happens('onBeforeRequest', 'other', { tabId: 8 });
  happens('onBeforeRequest', '1');
  happens('onResponseStarted', '1', { statusCode: 409 });
  happens('onBeforeRequest', '2');
  mock.timers.tick(100);
  assert.deepEqual(heard(), [], 'not before');
  connected('main');
  mock.timers.tick(100);
  const request = { url: about('1').url, method: 'POST' };
  assert.partialDeepStrictEqual(said, [
    { is: { on: 'cdp', tab: TAB, params: { type: 'Fetch', frameId: 'main', request } } },
    { is: { params: { response: { status: 409 } } } },
  ]);
  assert.deepEqual(heard(), ['first 1 requestWillBeSent', 'first 1 responseReceived', 'first 2 requestWillBeSent']);
  happens('onCompleted', '1');
  mock.timers.tick(5_000);
  happens('onErrorOccurred', '2', { error: 'net::ERR_CONNECTION_RESET' });
  assert.partialDeepStrictEqual(said[1], { is: { params: { errorText: 'net::ERR_CONNECTION_RESET' } } });
  assert.deepEqual(heard(), ['first 1 loadingFinished', 'first 2 loadingFailed'], 'however long that takes');
});

test('what the debugger tells of too is told once, whichever of the two is first', () => {
  const connected = requests.opened(TAB);
  happens('onBeforeRequest', '1');
  connected('main');
  requests.hears(TAB, { request: about('1') });
  mock.timers.tick(100);
  requests.hears(TAB, { request: about('2') });
  happens('onBeforeRequest', '2');
  for (const id of ['1', '2']) {
    happens('onResponseStarted', id, { statusCode: 200 });
    happens('onCompleted', id);
  }
  mock.timers.tick(5_000);
  assert.deepEqual(heard(), []);
});

test('what the debugger missed is told also when the browser is late with it', () => {
  requests.opened(TAB)('main');
  mock.timers.tick(100);
  happens('onBeforeRequest', '1');
  happens('onBeforeRequest', '2');
  happens('onResponseStarted', '1', { statusCode: 409 });
  happens('onCompleted', '1');
  mock.timers.tick(100);
  assert.deepEqual(heard(), ['first 1 requestWillBeSent', 'first 1 responseReceived', 'first 1 loadingFinished']);
  mock.timers.tick(2_000);
  assert.deepEqual(heard(), ['first 2 requestWillBeSent']);
  happens('onBeforeRequest', '3');
  happens('onCompleted', '3');
  happens('onCompleted', '2');
  assert.deepEqual(heard(), ['first 2 loadingFinished'], 'and nothing that begins later');
});

test('of a window that is gone before the program knew of it nothing is told', () => {
  const connected = requests.opened(TAB);
  happens('onBeforeRequest', '1');
  connected(undefined);
  happens('onCompleted', '1');
  mock.timers.tick(5_000);
  assert.deepEqual(heard(), []);
});
