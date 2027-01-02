// What the extension notes about its connections, against what the browser says. The browser here can tell that a
// connection ended before it answers that it was made, as Chrome does on a slow computer.
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';

type Told = (source: { tabId: number }, why: string) => void;
let isConnected = false;
let endsAtOnce = false;
let made = 0;
/** The browser takes until then to connect. */
let connects: Promise<void> | undefined;
const listeners: Told[] = [];
/** A command that the browser does not answer. */
let never = '';
/** The commands that went to the browser. */
const sent: unknown[] = [];
let lastEvent = 0;
let says: (source: { tabId: number }, method: string, params: object) => void = () => {};

async function answer(name: string, given: readonly unknown[]): Promise<unknown> {
  if (name === 'tabs.get') return { id: 1, status: 'complete', discarded: false };
  if (name === 'debugger.attach') {
    await connects;
    if (isConnected) throw new Error('Another debugger is already attached to the tab with id: 1.');
    made++;
    isConnected = !endsAtOnce;
    if (endsAtOnce) for (const listener of listeners) listener({ tabId: 1 }, 'target_closed');
    endsAtOnce = false;
    return undefined;
  }
  if (name === 'debugger.detach') isConnected = false;
  if (name !== 'debugger.sendCommand') return /query|getAll/.test(name) ? [] : {};
  if (!isConnected) throw new Error('Debugger is not attached to the tab with id: 1.');
  sent.push(given[1]);
  if (given[1] === never) return new Promise(() => {});
  return { targetInfo: { targetId: 'target' }, result: {}, method: given[1] };
}
const api = (name = ''): unknown =>
  new Proxy(() => {}, {
    get: (_, key) => api(name ? `${name}.${String(key)}` : String(key)),
    apply: (_, __, given: unknown[]) => {
      if (name === 'runtime.connectNative') return api('port');
      if (name === 'port.postMessage') return void (lastEvent = (given[0] as { event: number }).event);
      if (name === 'debugger.onDetach.addListener') return void listeners.push(given[0] as Told);
      if (name === 'debugger.onEvent.addListener') return void (says = given[0] as typeof says);
      return name === 'runtime.getURL' ? String(given[0]) : answer(name, given);
    },
  });
Object.assign(globalThis, { chrome: api() });

interface Debug {
  attach(give: { tab: number; agents: boolean; does: 'acts' }): Promise<unknown>;
  detach(tab: number): Promise<void>;
  command(give: { tab: number; method: string; params: object; heardThrough?: number }): Promise<unknown>;
  listen(adopted: () => void): void;
}
// By name: the compiler knows the browser's functions only in the extension.
const debug = (await import(new URL('../../../extension/debug.ts', import.meta.url).href)) as Debug;
const port = (await import(new URL('../../../extension/port.ts', import.meta.url).href)) as { connect(): void };
port.connect();
debug.listen(() => {});

test('a connection that ended before it was said to be made is made anew the next time', async () => {
  const connect = (): Promise<unknown> => debug.attach({ tab: 1, agents: true, does: 'acts' });
  endsAtOnce = true;
  await assert.rejects(connect(), /Debugger is not attached/);
  assert.deepEqual(await connect(), { target: 'target' });
  assert.equal(made, 2);
});

test('a tab that is let go of while the browser still connects it does not stay connected', async () => {
  await debug.detach(1);
  const slow = Promise.withResolvers<void>();
  connects = slow.promise;
  const connecting = debug.attach({ tab: 1, agents: true, does: 'acts' });
  const isRefused = assert.rejects(connecting, /Nobody uses the tab any more/);
  await debug.detach(1);
  slow.resolve();
  await isRefused;
  assert.equal(isConnected, false);
  connects = undefined;
});

test('a PDF that the browser never finishes fails, and says what helps', async (t) => {
  await debug.attach({ tab: 1, agents: true, does: 'acts' });
  mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
  t.after(() => mock.timers.reset());
  never = 'Page.printToPDF';
  const pdf = debug.command({ tab: 1, method: never, params: {} });
  await new Promise((next) => setImmediate(next));
  mock.timers.tick(90_000);
  await assert.rejects(pdf, /Open the page in a new tab/);
  never = '';
});

test('an answer in transit only reaches the dialog the program heard about', async () => {
  await debug.attach({ tab: 1, agents: true, does: 'acts' });
  const method = 'Page.handleJavaScriptDialog';
  const reply = (heardThrough: number) => debug.command({ tab: 1, method, params: { accept: true }, heardThrough });
  const ask = () => says({ tabId: 1 }, 'Page.javascriptDialogOpening', { type: 'confirm', message: 'Continue?' });
  sent.length = 0;
  ask();
  const first = lastEvent;
  says({ tabId: 1 }, 'Page.javascriptDialogClosed', {});
  ask();
  await reply(first);
  assert.deepEqual(sent, []);
  await reply(lastEvent);
  assert.deepEqual(sent, [method]);
  says({ tabId: 1 }, 'Page.javascriptDialogClosed', {});
  await reply(lastEvent);
  assert.deepEqual(sent, [method]);
});
