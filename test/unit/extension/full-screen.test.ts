// Chrome can fill just a tab or make the whole window fullscreen. Only the latter needs to be undone.
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

let activated: (tab: { tabId: number; windowId: number }) => void = () => {};
let focused: (window: number) => void = () => {};
const brought: unknown[] = [];
const selected: unknown[] = [];
const reported: unknown[] = [];
let state = 'normal';
let hasScreen = false;
let exits = 0;
let leaving: Promise<void> = Promise.resolve();
const changes = new Set<() => void>();
Object.assign(globalThis, {
  document: {
    get fullscreenElement() {
      return hasScreen ? {} : null;
    },
    exitFullscreen: async () => {
      exits++;
      await leaving;
      hasScreen = false;
    },
    addEventListener: (_: 'fullscreenchange', done: () => void) => changes.add(done),
    removeEventListener: (_: 'fullscreenchange', done: () => void) => changes.delete(done),
  },
});

async function answer(name: string, [first]: readonly unknown[]): Promise<unknown> {
  if (name === 'tabs.get') return { id: 1, windowId: 1, active: true, status: 'complete', discarded: false };
  if (name === 'windows.get') return { state };
  if (name === 'windows.getAll') return [{ id: 1 }, { id: 2, focused: true }];
  if (name === 'tabs.query') return [{ id: 2, windowId: 1 }];
  if (name === 'tabs.update') selected.push(first);
  if (name === 'windows.update') brought.push(first);
  if (name === 'port.postMessage') {
    const { is } = first as { is: { on: string } };
    if (is.on === 'asks') reported.push(is);
  }
  if (name === 'scripting.executeScript') {
    const { func, args = [] } = first as { func?: (...given: unknown[]) => unknown; args?: unknown[] };
    return [{ result: await func?.(...args) }];
  }
  if (name === 'debugger.sendCommand') return { targetInfo: { targetId: 'target' }, result: {} };
  return {};
}
const api = (name = ''): unknown =>
  new Proxy(() => {}, {
    get: (_, key) => api(name ? `${name}.${String(key)}` : String(key)),
    apply: (_, __, given: unknown[]) => {
      if (name === 'runtime.connectNative') return api('port');
      if (name === 'tabs.onActivated.addListener') activated = given[0] as typeof activated;
      if (name === 'windows.onFocusChanged.addListener') focused = given[0] as typeof focused;
      return name === 'runtime.getURL' ? String(given[0]) : answer(name, given);
    },
  });
Object.assign(globalThis, { chrome: api() });

const its = <T>(file: string): Promise<T> => import(new URL(`../../../extension/${file}`, import.meta.url).href);
// By name: the compiler knows the browser's functions only in the extension.
const debug = await its<{ attach(give: object): Promise<unknown> }>('debug.ts');
const fullScreen = await its<{ listen(): void; settled(tab: number): Promise<void> | undefined }>('full-screen.ts');
const windows = await its<{ listen(): void }>('windows.ts');
const focus = await its<{ listen(): void }>('focus.ts');
const port = await its<{ connect(): void }>('port.ts');
mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1e12 });
await debug.attach({ tab: 1, agents: true });
windows.listen();
focus.listen();
fullScreen.listen();
port.connect();

const settle = (): Promise<void> => new Promise((next) => setImmediate(next));
const tab = { tabId: 1, windowId: 1 };
const refusal = { on: 'asks', tab: 1, what: 'full screen', refused: true };

beforeEach(async () => {
  mock.timers.tick(10_000);
  activated({ tabId: 2, windowId: 1 });
  focused(2);
  await settle();
  brought.length = 0;
  selected.length = 0;
  reported.length = 0;
  exits = 0;
  state = 'fullscreen';
  hasScreen = true;
  leaving = Promise.resolve();
  changes.clear();
});

test('a page that fills just its tab keeps it', async () => {
  state = 'normal';
  activated(tab);
  await settle();
  assert.equal(hasScreen, true);
  assert.deepEqual([exits, selected, brought, reported], [0, [], [], []]);
});

test('the window goes fullscreen while its tab is already active', async () => {
  state = 'normal';
  activated(tab);
  await settle();
  state = 'fullscreen';
  focused(1);
  await settle();
  assert.equal(hasScreen, false);
  assert.deepEqual([exits, selected, brought, reported], [1, [], [2], [refusal]]);
});

test('activation and focus together cause one exit, then restore the tab and the person’s window', async () => {
  const done = Promise.withResolvers<void>();
  leaving = done.promise;
  activated(tab);
  await settle();
  focused(1);
  await settle();
  let ready = false;
  void Promise.resolve(fullScreen.settled(1)).then(() => (ready = true));
  await settle();
  assert.equal(ready, false, 'a click waits for the exit');
  assert.equal(exits, 1);
  done.resolve();
  await settle();
  assert.equal(ready, true);
  assert.equal(hasScreen, false);
  assert.deepEqual([exits, selected, brought, reported], [1, [2], [2], [refusal]]);
});

test('Chrome reports a fullscreen window before the document has the screen', async () => {
  hasScreen = false;
  activated(tab);
  await settle();
  hasScreen = true;
  for (const change of changes) change();
  await settle();
  assert.equal(hasScreen, false);
  assert.deepEqual(reported, [refusal]);
});

test('a fullscreen browser with no fullscreen element is left alone', async () => {
  hasScreen = false;
  activated(tab);
  await settle();
  mock.timers.tick(1_000);
  await settle();
  assert.deepEqual([exits, selected, brought, reported], [0, [], [], []]);
});

test('an unresponsive page cannot hold the next click indefinitely', async () => {
  const done = Promise.withResolvers<void>();
  leaving = done.promise;
  activated(tab);
  await settle();
  let ready = false;
  void Promise.resolve(fullScreen.settled(1)).then(() => (ready = true));
  mock.timers.tick(2_900);
  await settle();
  assert.equal(ready, false);
  mock.timers.tick(100);
  await settle();
  assert.equal(ready, true);
  assert.deepEqual(reported, [], 'Chrome has not confirmed that the page left');
  done.resolve();
  await settle();
});
