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
/** What the extension asked the helper. */
const questions: object[] = [];
let inFront: number | undefined;
/** Windows that are open, besides the one in front. */
let behind: readonly number[] = [];
/** The window with our own page in it. */
let ours: number | undefined;
/** In the Dock or the taskbar. */
let minimized: number | undefined;
/** It answers nothing. */
let isStill = false;

/** Each has a place of its own. */
const placeOf = (window: number) => ({ left: window * 10, top: 0, width: 600, height: 500 });

function answer(name: string, [first]: readonly unknown[]): unknown {
  if (name === 'runtime.getURL') return `chrome-extension://tabctl/${String(first)}`;
  if (name === 'windows.update') brought.push(first);
  if (name === 'runtime.connectNative') return api('port');
  if (name === 'port.postMessage') {
    const { is } = first as { is: { on: string } };
    if (is.on === 'front') here++;
    if (is.on === 'inFront') questions.push(is);
  }
  if (name === 'windows.getAll') {
    if (isStill) return new Promise(() => {});
    const all = [...behind, ...(inFront === undefined ? [] : [inFront])];
    return Promise.resolve(all.map((id) => ({ id, focused: id === inFront, ...placeOf(id) })));
  }
  if (name === 'windows.get') {
    const state = first === minimized ? 'minimized' : 'normal';
    return Promise.resolve({ id: first, state, ...placeOf(Number(first)) });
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
  isWatched(is: boolean): void;
  answered(answer: { id: number; is: string; at: object | null }): void;
  listen(): void;
  markAgents(window: number): void;
  onFocus(listener: (window: number, at: number) => void): void;
  takeBack(moment: number): Promise<void>;
  pressing<T>(tab: number, press: { type?: unknown }, run: () => Promise<T>): Promise<T>;
}
// By name: the compiler knows the browser's functions only in the extension.
const its = <T>(file: string): Promise<T> => import(new URL(`../../../extension/${file}`, import.meta.url).href);
const focus = await its<Focus>('focus.ts');
const windows = await its<{ listen(): void }>('windows.ts');
const port = await its<{ connect(): void }>('port.ts');

const settle = (): Promise<void> => new Promise((next) => setImmediate(next));
function happens(name: string, ...what: readonly unknown[]): void {
  for (const listener of listeners.get(name) ?? []) listener(...what);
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
port.connect();
await settle();

const [LEFT, RIGHT, AGENTS, POPUP] = [1, 2, 3, 20];
beforeEach(async () => {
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

test('where a helper sees the clicks of the person, it says whether they are in the window in front', async () => {
  const last = (): unknown => questions.at(-1);
  const asks = (id: number, kind: string, window: number) => ({ on: 'inFront', id, kind, at: placeOf(window) });
  focus.isWatched(true);
  try {
    focus.markAgents(AGENTS);
    await comes(AGENTS);
    assert.deepEqual([questions, brought], [[asks(1, 'agents', AGENTS)], []], 'it only asks');
    focus.answered({ id: 1, is: 'away', at: null });
    await pass(2_000);
    assert.deepEqual(brought, [], 'they are in another app');

    await comes(RIGHT);
    focus.answered({ id: 2, is: 'person', at: null });
    await settle();
    assert.deepEqual([last(), here], [asks(2, 'persons', RIGHT), 1]);

    behind = [LEFT, RIGHT];
    await comes(AGENTS);
    focus.answered({ id: 3, is: 'back', at: placeOf(LEFT) });
    await settle();
    assert.deepEqual(brought, [LEFT], 'the one at that place');
    await pass(100);
    assert.equal(questions.length, 4, 'nothing came of it, so it asks again');
    focus.answered({ id: 4, is: 'person', at: null });
    await pass(2_000);
    assert.deepEqual([brought, here], [[LEFT], 2], 'by now they have clicked there');

    await comes(POPUP);
    focus.markAgents(POPUP);
    focus.answered({ id: 5, is: 'person', at: null });
    await settle();
    assert.deepEqual([last(), here], [asks(6, 'agents', POPUP), 2], 'nobody knew yet whose');
    focus.answered({ id: 6, is: 'back', at: null });
    await settle();
    assert.deepEqual(brought, [LEFT, RIGHT], 'without a place the last one of theirs, and none of the agents');

    focus.answered({ id: 0, is: 'back', at: placeOf(LEFT) });
    await settle();
    assert.deepEqual(brought, [LEFT, RIGHT, LEFT], 'also when it had not asked');

    minimized = RIGHT;
    focus.answered({ id: 0, is: 'back', at: null });
    await settle();
    assert.deepEqual(brought, [LEFT, RIGHT, LEFT], 'one that they have put away stays there');
    minimized = undefined;

    inFront = POPUP;
    focus.answered({ id: 0, is: 'away', at: null });
    await settle();
    assert.deepEqual(last(), asks(7, 'agents', POPUP), 'Chrome had not told that this one came');
    focus.answered({ id: 7, is: 'away', at: null });

    await comes(LEFT);
    await pass(600);
    assert.equal(here, 3, 'without an answer the browser says it as well as it can');
  } finally {
    behind = [];
    focus.isWatched(false);
    for (const window of [RIGHT, AGENTS, POPUP]) happens('windows.onRemoved', window);
  }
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

test('a page that an agent uses asks something, which brings its window here on a Mac: it goes back', async () => {
  happens('tabs.onActivated', { tabId: 7, windowId: RIGHT });
  happens('debugger.onEvent', { tabId: 7 }, 'Page.javascriptDialogOpening', { type: 'confirm' });
  await comes(RIGHT);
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

test('when Chrome stops answering, a popup can bring its window to the front later', async () => {
  focus.markAgents(AGENTS);
  await pass(4_000);
  happens('tabs.onCreated', { id: 20, windowId: AGENTS, active: true });
  await pass(100);
  isStill = true;
  await pass(2_000);
  isStill = false;
  await comes(AGENTS);
  assert.deepEqual([brought, here], [[LEFT], 0]);
  await comes(LEFT);
  await comes(AGENTS);
  assert.deepEqual([brought, here], [[LEFT], 1], 'a subsequent switch is the person’s');
});

test('the front that is on its way back does not take the person out of the window they go to meanwhile', async () => {
  focus.markAgents(AGENTS);
  await comes(AGENTS);
  await comes(RIGHT);
  await comes(LEFT);
  assert.deepEqual(brought, [LEFT, RIGHT]);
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
