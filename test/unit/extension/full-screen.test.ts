// When a page that had the screen in Vivaldi gets clicks and keys again. The browser throws away what comes before the
// page has drawn in its old size. The browser here has one tab, and the test says when its window grows and shrinks.
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

type Listener = (what: object) => void;
let activated: Listener = () => {};
let focused: (window: number) => void = () => {};
const brought: unknown[] = [];
let size = { width: 1231, height: 780 };
let hasScreen = false;
let drawings: (() => void)[] = [];
let changes: (() => void)[] = [];
Object.assign(globalThis, {
  document: {
    get fullscreenElement() {
      return hasScreen ? {} : null;
    },
    exitFullscreen: async () => void (hasScreen = false),
    addEventListener: (_: 'fullscreenchange', done: () => void) => void changes.push(done),
    removeEventListener: (_: 'fullscreenchange', done: () => void) =>
      void (changes = changes.filter((one) => one !== done)),
  },
  requestAnimationFrame: (done: () => void) => void drawings.push(done),
});

async function answer(name: string, [first]: readonly unknown[]): Promise<unknown> {
  if (name === 'tabs.get') return { id: 1, status: 'complete', discarded: false, ...size };
  if (name === 'windows.getAll')
    return [
      { id: 1, vivExtData: '' },
      { id: 2, focused: true },
    ];
  if (name === 'tabs.query') return [{ windowId: 1 }];
  if (name === 'windows.update') brought.push(first);
  if (name === 'scripting.executeScript') {
    const { func, args = [] } = first as { func?: (...given: unknown[]) => unknown; args?: unknown[] };
    return [{ result: await func?.(...args) }];
  }
  if (name === 'debugger.sendCommand') return { targetInfo: { targetId: 'target' }, result: {} };
  return /query|getAll/.test(name) ? [] : {};
}
const api = (name = ''): unknown =>
  new Proxy(() => {}, {
    get: (_, key) => api(name ? `${name}.${String(key)}` : String(key)),
    apply: (_, __, given: unknown[]) => {
      if (name === 'tabs.onActivated.addListener') activated = given[0] as Listener;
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
await debug.attach({ tab: 1, agents: true, does: 'acts' });
windows.listen();
focus.listen();
fullScreen.listen();

async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 20) {
    mock.timers.tick(20);
    for (let i = 0; i < 5; i++) await new Promise((next) => setImmediate(next));
  }
}
async function draws(): Promise<void> {
  for (const done of drawings.splice(0)) done();
  await pass(20);
}
/** A click comes now, in a message of its own. Tells whether the page gets it. */
async function click(): Promise<() => boolean> {
  let isThrough = false;
  await new Promise((next) => setImmediate(next));
  void Promise.resolve(fullScreen.settled(1)).then(() => (isThrough = true));
  return () => isThrough;
}
const NORMAL = { width: 1231, height: 780 };

beforeEach(async () => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  size = NORMAL;
  brought.length = 0;
  drawings = [];
  changes = [];
});

test('the window grows and shrinks in steps after the page has lost the screen: a click waits for all of it', async () => {
  hasScreen = true;
  activated({ tabId: 1, windowId: 1 });
  const isThrough = await click();
  await pass(60);
  assert.equal(hasScreen, false);
  for (const step of [
    { width: 1400, height: 1000 },
    { width: 1351, height: 880 },
  ]) {
    size = step;
    await pass(60);
    await draws();
    assert.equal(isThrough(), false);
  }
  size = NORMAL;
  await pass(60);
  assert.equal(isThrough(), false, 'it has not drawn yet');
  await draws();
  await draws();
  assert.equal(isThrough(), true);
});

test('the window never grows: a click waits half a second', async () => {
  hasScreen = true;
  activated({ tabId: 1, windowId: 1 });
  const isThrough = await click();
  await pass(400);
  assert.equal(isThrough(), false);
  await pass(200);
  await draws();
  await draws();
  assert.equal(isThrough(), true);
});

test('the window has grown already: a click waits for the page to draw at its smaller size', async () => {
  size = { width: 1400, height: 1000 };
  hasScreen = true;
  activated({ tabId: 1, windowId: 1 });
  const isThrough = await click();
  await pass(60);
  size = NORMAL;
  await pass(600);
  assert.equal(isThrough(), false);
  await draws();
  assert.equal(isThrough(), false);
  await draws();
  assert.equal(isThrough(), true);
});

test('the page never draws: a click waits three seconds', async () => {
  hasScreen = true;
  activated({ tabId: 1, windowId: 1 });
  const isThrough = await click();
  await pass(2_900);
  assert.equal(isThrough(), false);
  await pass(200);
  assert.equal(isThrough(), true);
});

test('a tab comes to the front and its page never had the screen: a click goes out at once', async () => {
  activated({ tabId: 1, windowId: 1 });
  const isThrough = await click();
  await pass(20);
  assert.equal(isThrough(), true);
});

test('the browser tells of the tab before its page has the screen: it has to leave all the same', async () => {
  activated({ tabId: 1, windowId: 1 });
  await pass(40);
  hasScreen = true;
  for (const change of changes.splice(0)) change();
  await pass(20);
  assert.equal(hasScreen, false);
  const isThrough = await click();
  await pass(60);
  assert.equal(isThrough(), false, 'and a click waits as in any other case');
});

test('the browser tells of it twice: the second time ends no wait', async () => {
  hasScreen = true;
  activated({ tabId: 1, windowId: 1 });
  await pass(60);
  activated({ tabId: 1, windowId: 1 });
  await pass(60);
  const isThrough = await click();
  await pass(60);
  assert.equal(isThrough(), false);
});

test('the agents’ window comes forward again as the screen returns to its old size', async () => {
  await pass(4_000);
  hasScreen = true;
  activated({ tabId: 1, windowId: 1 });
  await pass(60);
  size = { width: 1400, height: 1000 };
  await pass(1_040);
  focused(1);
  await pass(20);
  assert.deepEqual(brought, [2]);
  size = NORMAL;
  await draws();
  await draws();
  await pass(4_000);
  focused(1);
  await pass(20);
  assert.deepEqual(brought, [2], 'the person can go there afterwards');
});
