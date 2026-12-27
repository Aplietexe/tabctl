// What the extension notes about its connections, against what the browser says. The browser here can tell that a
// connection ended before it answers that it was made, as Chrome does on a slow computer.
import assert from 'node:assert/strict';
import { test } from 'node:test';

type Told = (source: { tabId: number }, why: string) => void;
let isConnected = false;
let endsAtOnce = false;
let made = 0;
const listeners: Told[] = [];

async function answer(name: string, given: readonly unknown[]): Promise<unknown> {
  if (name === 'tabs.get') return { id: 1, status: 'complete', discarded: false };
  if (name === 'debugger.attach') {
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
  return { targetInfo: { targetId: 'target' }, result: {}, method: given[1] };
}
const api = (name = ''): unknown =>
  new Proxy(() => {}, {
    get: (_, key) => api(name ? `${name}.${String(key)}` : String(key)),
    apply: (_, __, given: unknown[]) => {
      if (name === 'debugger.onDetach.addListener') return void listeners.push(given[0] as Told);
      return name === 'runtime.getURL' ? String(given[0]) : answer(name, given);
    },
  });
Object.assign(globalThis, { chrome: api() });

interface Debug {
  attach(give: { tab: number; agents: boolean; does: 'acts' }): Promise<unknown>;
  listen(adopted: () => void): void;
}
// By name: the compiler knows the browser's functions only in the extension.
const debug = (await import(new URL('../../../extension/debug.ts', import.meta.url).href)) as Debug;
debug.listen(() => {});

test('a connection that ended before it was said to be made is made anew the next time', async () => {
  const connect = (): Promise<unknown> => debug.attach({ tab: 1, agents: true, does: 'acts' });
  endsAtOnce = true;
  await assert.rejects(connect(), /Debugger is not attached/);
  assert.deepEqual(await connect(), { target: 'target' });
  assert.equal(made, 2);
});
