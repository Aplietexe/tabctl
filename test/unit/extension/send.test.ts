// What becomes of a command that the browser refuses because a frame of another extension is in the page. The browser
// here refuses the first of each kind.
import assert from 'node:assert/strict';
import { test } from 'node:test';

const REFUSED = 'Cannot access a chrome-extension:// URL of different extension';
const asked: string[] = [];
let refuses = '';

function answer(name: string, given: readonly unknown[]): unknown {
  if (name === 'runtime.getURL') return String(given[0]);
  if (name === 'tabs.get') return Promise.resolve({ id: 1, status: 'complete', discarded: false });
  if (name !== 'debugger.sendCommand') return Promise.resolve(/query|getAll/.test(name) ? [] : {});
  const [, method] = given;
  if (method === refuses || asked.includes(String(method))) asked.push(String(method));
  if (method !== refuses) return Promise.resolve({ targetInfo: { targetId: 'target' }, result: {} });
  refuses = '';
  return Promise.reject(new Error(REFUSED));
}
const api = (name = ''): unknown =>
  new Proxy(() => {}, {
    get: (_, key) => api(name ? `${name}.${String(key)}` : String(key)),
    apply: (_, __, given: unknown[]) => answer(name, given),
  });
Object.assign(globalThis, { chrome: api() });

interface Debug {
  attach(give: { tab: number; agents: boolean; does: 'acts' }): Promise<unknown>;
  command(give: { tab: number; method: string; params: object }): Promise<unknown>;
}
// By name: the compiler knows the browser's functions only in the extension.
const debug = (await import(new URL('../../../extension/debug.ts', import.meta.url).href)) as Debug;
await debug.attach({ tab: 1, agents: true, does: 'acts' });

const command = (method: string): Promise<unknown> => {
  asked.length = 0;
  refuses = method;
  return debug.command({ tab: 1, method, params: {} });
};

test('a command that changes nothing for the page goes out again', async () => {
  await command('DOM.enable');
  assert.deepEqual(asked, ['DOM.enable', 'DOM.enable']);
});

test('a press does not: by then its release can have gone out', async () => {
  await assert.rejects(command('Input.dispatchMouseEvent'), new Error(REFUSED));
  await new Promise((next) => setTimeout(next, 80));
  assert.deepEqual(asked, ['Input.dispatchMouseEvent']);
});
