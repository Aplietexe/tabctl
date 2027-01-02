import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';

type NewTab = { url: string; windowId: number; active: boolean };
const tabs: (NewTab & { id: number; status: string; autoDiscardable: boolean })[] = [];
const opened: { url: string; focused: boolean }[] = [];
const removed: number[] = [];
let listing: Promise<void> = Promise.resolve();
/** The person closes the window as soon as it is there. */
let isClosedAtOnce = false;
const marker = 'chrome-extension://tabctl/agents.html';

function add(tab: NewTab) {
  const made = { ...tab, id: tabs.length + 1, status: 'complete', autoDiscardable: true };
  tabs.push(made);
  return made;
}

Object.assign(globalThis, {
  chrome: {
    runtime: {
      getURL: (page: string) => `chrome-extension://tabctl/${page}`,
      getPlatformInfo: async () => ({ os: 'win' }),
    },
    storage: { local: { set: async () => {} } },
    windows: {
      create: async (window: { url: string; focused: boolean }) => {
        const id = opened.push(window);
        if (!isClosedAtOnce) add({ windowId: id, url: window.url, active: true });
        return { id };
      },
      get: async (id: number) => {
        if (!tabs.some((tab) => tab.windowId === id)) throw new Error(`No window with id: ${id}.`);
        return { id };
      },
      remove: async (id: number) => void removed.push(id),
    },
    tabs: {
      create: async (tab: NewTab) => add(tab),
      update: async (id: number, change: object) => Object.assign(tabs[id - 1]!, change),
      query: async ({ windowId, url }: { windowId?: number; url?: string }) => {
        const snapshot = tabs.filter((tab) => (!windowId || tab.windowId === windowId) && (!url || tab.url === url));
        if (windowId !== undefined) await listing;
        return snapshot;
      },
    },
  },
});

const extension = <T>(file: string): Promise<T> => import(new URL(`../../../extension/${file}`, import.meta.url).href);
const agent = await extension<{ create(): Promise<{ tab: number }>; all(): Promise<{ id: number }[]> }>('tabs.ts');
const windows = await extension<{ closeWhenEmpty(): Promise<void> }>('windows.ts');

beforeEach(() => {
  opened.length = 0;
  removed.length = 0;
  tabs.length = 0;
  listing = Promise.resolve();
});

test('two simultaneous scripts get separate blank tabs in one background window', async () => {
  const made = await Promise.all([agent.create(), agent.create()]);
  assert.deepEqual(opened, [{ url: marker, focused: false }]);
  const created = made.map(({ tab }) => tab).toSorted((a, b) => a - b);
  const listed = (await agent.all()).map(({ id }) => id);
  assert.deepEqual(created, [2, 3]);
  assert.deepEqual(listed, created);
  for (const { tab } of made) {
    const { windowId, url, active, autoDiscardable } = tabs[tab - 1]!;
    assert.deepEqual([windowId, url, active, autoDiscardable], [1, 'about:blank', false, false]);
  }
});

test('a window that the person closes while it opens keeps no script waiting, and the next one gets a new window', async () => {
  isClosedAtOnce = true;
  await assert.rejects(agent.create(), /No window with id/);
  isClosedAtOnce = false;
  assert.deepEqual(await agent.create(), { tab: 2 });
  assert.equal(opened.length, 2);
});

test('an old list of tabs cannot close the window of a new script', async () => {
  add({ url: marker, windowId: 1, active: true });
  await windows.closeWhenEmpty();
  const delayed = Promise.withResolvers<void>();
  listing = delayed.promise;
  const closing = windows.closeWhenEmpty();
  await new Promise((next) => setImmediate(next));
  await agent.create();
  delayed.resolve();
  await closing;
  await windows.closeWhenEmpty();
  assert.deepEqual(removed, []);
  tabs.pop();
  await windows.closeWhenEmpty();
  assert.deepEqual(removed, []);
  await windows.closeWhenEmpty();
  assert.deepEqual(removed, [1]);
});
