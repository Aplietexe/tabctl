// Whether a window that gets the focus has it from the person or from us. The browser here only notes what it is asked, and
// the test says what happens and how much time passes.
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';

/** No window of the browser. */
const NONE = -1;

type Listener = (...given: readonly unknown[]) => void;
const listeners = new Map<string, Listener[]>();
/** The windows that the extension brought to the front. */
const brought: unknown[] = [];
let inFront: number | undefined;
/** Windows that are open, besides the one in front. */
let behind: readonly number[] = [];
/** The window with our own page in it. */
let ours: number | undefined;
/** It answers nothing. */
let isStill = false;
let previews: Promise<{ id: string; url: string }[]> = Promise.resolve([]);

function answer(name: string, [first]: readonly unknown[]): unknown {
  if (name === 'runtime.getURL') return `chrome-extension://tabctl/${String(first)}`;
  if (name === 'windows.update') brought.push(first);
  if (name === 'debugger.getTargets') return previews;
  if (name === 'windows.getAll') {
    if (isStill) return new Promise(() => {});
    const all = [...behind, ...(inFront === undefined ? [] : [inFront])];
    return Promise.resolve(all.map((id) => ({ id, focused: id === inFront, vivExtData: '' })));
  }
  if (name === 'tabs.query') return Promise.resolve(ours === undefined ? [] : [{ windowId: ours }]);
  return Promise.resolve(undefined);
}
const api = (name = ''): unknown =>
  new Proxy(() => {}, {
    get(_, key) {
      if (key === 'WINDOW_ID_NONE') return NONE;
      if (key !== 'addListener') return api(name ? `${name}.${String(key)}` : String(key));
      return (listener: Listener) => void listeners.set(name, [...(listeners.get(name) ?? []), listener]);
    },
    apply: (_, __, given: unknown[]) => answer(name, given),
  });
Object.assign(globalThis, { chrome: api() });

interface Focus {
  listen(): void;
  makingIn<T>(window: number, make: () => Promise<T>): Promise<T>;
  markAgents(window: number): void;
  onPerson(listener: () => void): void;
  onFocus(listener: (window: number, at: number) => void): void;
  takeBack(moment: number): Promise<void>;
  pressing<T>(tab: number, press: { type?: unknown }, run: () => Promise<T>): Promise<T>;
}
// By name: the compiler knows the browser's functions only in the extension.
const its = <T>(file: string): Promise<T> => import(new URL(`../../../extension/${file}`, import.meta.url).href);
const focus = await its<Focus>('focus.ts');
const prints = await its<{ hearsPrint(method: string): void }>('prints.ts');
const windows = await its<{ listen(): void; isVivaldi(): Promise<boolean> }>('windows.ts');

const settle = (): Promise<void> => new Promise((next) => setImmediate(next));
function happens(name: string, what: unknown): void {
  for (const listener of listeners.get(name) ?? []) listener(what);
}
/** The browser tells that this window has the focus. */
async function comes(window: number): Promise<void> {
  inFront = window === NONE ? undefined : window;
  happens('windows.onFocusChanged', window);
  await settle();
}
async function pass(ms: number): Promise<void> {
  // in steps, for what waits several times
  for (let left = ms; left > 0; left -= 50) {
    mock.timers.tick(Math.min(left, 50));
    await settle();
  }
}

/** How often the person was seen to come. */
let here = 0;
mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1e12 });
windows.listen();
focus.listen();
focus.onPerson(() => here++);
await settle();

const [LEFT, RIGHT, AGENTS] = [1, 2, 3];
beforeEach(async () => {
  previews = Promise.resolve([]);
  await pass(60_000);
  await comes(LEFT);
  await pass(60_000);
  brought.length = 0;
  here = 0;
});

test('a window that opens for agents is sent back, and again as long as nothing comes of it', async () => {
  focus.markAgents(AGENTS);
  await comes(AGENTS);
  assert.deepEqual([brought, here], [[LEFT], 0]);
  await pass(100);
  assert.deepEqual(brought, [LEFT, LEFT], 'the browser was busy, or the system did not let it');
  await comes(LEFT);
  await pass(5_000);
  assert.deepEqual([brought, here], [[LEFT, LEFT], 0]);
});

test("the window that opens with our own page in it is the agents' before it gets the focus", async () => {
  happens('windows.onCreated', { id: AGENTS + 1 });
  happens('tabs.onCreated', {
    id: 1,
    windowId: AGENTS + 1,
    url: '',
    pendingUrl: 'chrome-extension://tabctl/agents.html',
  });
  await comes(AGENTS + 1);
  assert.deepEqual([brought, here], [[LEFT], 0]);
});

test('one that came before anybody knew whose it is goes back too', async () => {
  await comes(AGENTS + 2);
  focus.markAgents(AGENTS + 2);
  assert.deepEqual(brought, [LEFT]);
});

test('also when that is known in the same moment', async () => {
  const first = comes(AGENTS + 3);
  focus.markAgents(AGENTS + 3);
  await first;
  await pass(100);
  assert.deepEqual(brought, [LEFT, LEFT], 'and not to the window of the agents');
});

const press = (tab: number): Promise<void> => focus.pressing(tab, { type: 'mousePressed' }, () => Promise.resolve());

test('a press in the tab in front of a window brings it here: it goes back, also when that tab is closed at once', async () => {
  happens('tabs.onActivated', { tabId: 7, windowId: RIGHT });
  await press(7);
  const first = comes(RIGHT);
  happens('tabs.onActivated', { tabId: 8, windowId: RIGHT });
  await first;
  assert.deepEqual([brought, here], [[LEFT], 0]);
});

test('a press in a tab behind another brings nothing here, so it is the person who comes', async () => {
  happens('tabs.onActivated', { tabId: 7, windowId: RIGHT });
  await press(9);
  await comes(RIGHT);
  assert.deepEqual([brought, here], [[], 1]);
});

test('also when the person has not been in any of their windows: one of theirs comes to the front', async () => {
  for (const window of [LEFT, RIGHT]) happens('windows.onRemoved', window);
  behind = [AGENTS + 5, 9];
  focus.markAgents(AGENTS + 5);
  await comes(AGENTS + 5);
  assert.deepEqual([brought, here], [[9], 0]);
  behind = [];
});

test('one that a page brought to the front goes back, however long the computer needs', async () => {
  ours = AGENTS + 6;
  let told = 0;
  focus.onFocus((_, at) => (told = at));
  const first = comes(ours);
  await pass(1_000);
  await focus.takeBack(told);
  await first;
  assert.deepEqual(brought, [LEFT]);
});

test('but not when the person was in it before', async () => {
  ours = AGENTS + 6;
  await comes(ours);
  await pass(1_000);
  await focus.takeBack(Date.now());
  assert.deepEqual(brought, []);
  ours = undefined;
});

test('the person can go to the window of the agents, once it has opened', async () => {
  focus.markAgents(AGENTS);
  await pass(4_000);
  await comes(AGENTS);
  assert.deepEqual([brought, here], [[], 1]);
});

test('focus from a popup waits for the browser, but a later visit is the person’s', async () => {
  focus.markAgents(AGENTS);
  await pass(4_000);
  const popup = () => happens('tabs.onCreated', { id: 20, windowId: AGENTS, active: true });
  popup();
  mock.timers.tick(835);
  await comes(AGENTS);
  assert.deepEqual(brought, [LEFT]);
  await comes(LEFT);
  await pass(4_000);
  popup();
  await pass(650);
  await comes(AGENTS);
  assert.deepEqual(brought, [LEFT]);
  assert.equal(here, 1);
});

/** A tab is made in this window. Gives what ends that. */
function making(window: number): () => Promise<void> {
  const made = Promise.withResolvers<void>();
  void focus.makingIn(window, () => made.promise);
  return async () => {
    made.resolve();
    await settle();
  };
}

for (const [when, ends] of [
  ['while', false],
  ['right after', true],
] as const)
  test(`who goes to another window stays there, when the one they were in comes to the front ${when} a slow browser makes a tab there`, async () => {
    const end = making(LEFT);
    await comes(RIGHT);
    assert.deepEqual([brought, here], [[], 1]);
    await pass(5_000);
    if (ends) {
      await end();
      await pass(60);
    }
    await comes(LEFT);
    assert.deepEqual([brought, here], [[RIGHT], 1]);
    await end();
  });

test('who comes back after the tab brought the window to the front once is not sent away again', async () => {
  const end = making(LEFT);
  await comes(RIGHT);
  await end();
  await comes(LEFT);
  await comes(RIGHT);
  await pass(100);
  brought.length = 0;
  await comes(LEFT);
  await pass(5_000);
  assert.deepEqual([brought, here], [[], 2]);
});

test('nor is who comes back later, when the tab brought nothing to the front', async () => {
  const end = making(LEFT);
  await comes(RIGHT);
  await end();
  await pass(600);
  await comes(LEFT);
  assert.deepEqual([brought, here], [[], 2]);
});

test('a browser that stands still brings it later', async () => {
  const end = making(LEFT);
  await comes(RIGHT);
  await end();
  await pass(100);
  isStill = true;
  await pass(2_000);
  isStill = false;
  await comes(LEFT);
  assert.deepEqual([brought, here], [[RIGHT], 1]);
});

test('the front that is on its way back does not take the person out of the window they go to meanwhile', async () => {
  focus.markAgents(AGENTS);
  await comes(AGENTS);
  await comes(RIGHT);
  await comes(LEFT);
  assert.deepEqual(brought, [LEFT, RIGHT]);
});

test('who comes back to the window they were in is noticed, also while a tab is made there', async () => {
  const end = making(LEFT);
  await comes(NONE);
  await comes(LEFT);
  assert.deepEqual([brought, here], [[], 1]);
  await end();
});

test('that the front was given back is not taken for the person', async () => {
  focus.markAgents(AGENTS);
  await comes(AGENTS);
  await comes(LEFT);
  assert.equal(here, 0);
  await comes(NONE);
  await comes(LEFT);
  assert.equal(here, 1, 'the next time it is the person');
});

const preview = [{ id: 'a', url: 'chrome://print/' }];

async function openVivaldi(): Promise<void> {
  await windows.isVivaldi();
  focus.markAgents(AGENTS);
  await pass(4_000);
  await comes(NONE);
  await pass(300);
}

test('Vivaldi brings print preview to the front before the frame says it printed', async () => {
  await openVivaldi();
  previews = Promise.resolve(preview);
  prints.hearsPrint('Page.documentOpened');
  await pass(2_000);
  await comes(NONE);
  await pass(5);
  await comes(AGENTS);
  assert.deepEqual([brought, here], [[LEFT], 0]);
});

test('a late answer about print preview cannot undo another visit in the same millisecond', async () => {
  await openVivaldi();
  const first = Promise.withResolvers<typeof preview>();
  previews = first.promise;
  prints.hearsPrint('Page.documentOpened');
  await comes(AGENTS);
  await comes(RIGHT);
  previews = Promise.resolve([]);
  await comes(AGENTS);
  first.resolve(preview);
  await settle();
  assert.deepEqual([brought, here], [[], 2]);
});

test('the person can switch windows while their own preview is open', async () => {
  await openVivaldi();
  previews = Promise.resolve(preview);
  await comes(NONE);
  await pass(300);
  prints.hearsPrint('Page.documentOpened');
  await comes(AGENTS);
  assert.deepEqual([brought, here], [[], 1]);
});

test('a new preview takes focus even when the person already has one open', async () => {
  await openVivaldi();
  previews = Promise.resolve(preview);
  await comes(NONE);
  await pass(300);
  previews = Promise.resolve([...preview, { id: 'b', url: 'chrome://print/' }]);
  await comes(AGENTS);
  assert.deepEqual([brought, here], [[LEFT], 0]);
});

test('closing an unrelated window during the lookup leaves the focus decision intact', async () => {
  await openVivaldi();
  const first = Promise.withResolvers<typeof preview>();
  previews = first.promise;
  prints.hearsPrint('Page.documentOpened');
  await comes(AGENTS);
  happens('windows.onRemoved', RIGHT);
  first.resolve(preview);
  await settle();
  assert.deepEqual([brought, here], [[LEFT], 0]);
});

test('a visit counts even when the browser cannot list previews', async () => {
  await openVivaldi();
  previews = Promise.reject(Error('target closed'));
  await comes(AGENTS);
  assert.deepEqual([brought, here], [[], 1]);
});
