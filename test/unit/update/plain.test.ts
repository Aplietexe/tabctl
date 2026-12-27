// What of `store` can move to another program, and that a password in it stays behind wherever it hides.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { pack, unpack } from '../../../src/program/update/memory.ts';
import { canMove } from '../../../src/program/update/plain.ts';
import { Secrets } from '../../../src/shared/secrets.ts';
import type { TabId } from '../../../src/shared/names.ts';

const PASSWORD = 'correct horse battery';
const holds = (text: string) => text.includes(PASSWORD);
class Own {
  field = 1;
}

test('plain data moves, whatever is inside what', () => {
  const round: unknown[] = [1];
  round.push(round);
  const all = [
    1,
    10n,
    'text',
    null,
    undefined,
    [1, { a: [2] }],
    new Map([[{ a: 1 }, new Set(['x'])]]),
    new Date(),
    /x/g,
    Buffer.from('x'),
    new Uint16Array([1, 2]),
    Object.create(null),
    round,
  ];
  for (const value of all) assert.equal(canMove(value, holds), true, String(typeof value));
});

test('what only this program can have does not', () => {
  const refuses = {
    get x(): number {
      throw Error('no');
    },
  };
  const all = [
    () => 1,
    Symbol('x'),
    new Own(),
    new Proxy({}, {}),
    { deep: [() => 1] },
    Promise.resolve(),
    new WeakMap(),
  ];
  for (const value of [...all, refuses, { [Symbol('x')]: 1 }, vm.runInNewContext('new (class X {})')])
    assert.equal(canMove(value, holds), false);
});

test('a password is found wherever it hides', () => {
  const all = [
    PASSWORD,
    `before ${PASSWORD} after`,
    { a: [{ b: PASSWORD }] },
    { [PASSWORD]: 1 },
    new Map([[PASSWORD, 1]]),
    new Set([PASSWORD]),
    new RegExp(PASSWORD),
    Buffer.from(PASSWORD),
    Buffer.from(PASSWORD, 'utf16le'),
    new TextEncoder().encode(PASSWORD).buffer,
  ];
  for (const value of all) assert.equal(canMove(value, holds), false, JSON.stringify(value));
});

test('packed and unpacked: each store once for all its tabs, and the names of what stays behind', () => {
  const secrets = new Secrets();
  const [one, two] = [1 as TabId, 2 as TabId] as const;
  secrets.typed(PASSWORD, one);
  const shared = { n: 41, list: new Map([['a', [1]]]), typed: PASSWORD, does: () => 1 };
  const { text, all } = pack(secrets, [{ tabs: [one, two], store: shared }]);
  assert.deepEqual(all, [{ tabs: [1, 2], kept: ['n', 'list'], lost: ['typed', 'does'] }]);
  const next = unpack(text);
  assert.deepEqual(next?.stores, [{ tabs: [1, 2], store: { n: 41, list: new Map([['a', [1]]]) } }]);

  const known = new Secrets();
  known.import(next?.secrets ?? '');
  assert.equal(known.clean(`it is ${PASSWORD}`, [two]), 'it is (hidden, 21 characters)');
  for (const damaged of ['', '{}', text.slice(0, -5)]) assert.equal(unpack(damaged), undefined);
});
