import assert from 'node:assert/strict';
import test from 'node:test';
import { newMark, render, write } from '../../../src/shared/answer.ts';
import { sayAll } from '../../../src/shared/facts.ts';
import type { AfterLogin, LoginField } from '../../../src/shared/facts/login.ts';

const read = (next: AfterLogin, filled: readonly LoginField[], x = 'x'): string => {
  const login = { name: x, user: x };
  const drafts = sayAll([{ about: 'login', is: 'filled in', site: 'uni.example', login, filled, next }]);
  return render({ parts: write(drafts, (text) => text) }, newMark());
};
const all = ['user name', 'password', 'code'] as const;
const address = 'https://uni.example/in';
/** One of each. The compiler asks for the missing ones. */
const each = (x: string): { readonly [K in AfterLogin['is']]: AfterLogin & { is: K } } => ({
  'still asks': { is: 'still asks', says: x },
  'asks no more': { is: 'asks no more', address, title: x },
  'not known': { is: 'not known', address },
  'no code saved': { is: 'no code saved' },
  'moved away': { is: 'moved away', missing: 'password', address },
  'sends elsewhere': { is: 'sends elsewhere', missing: 'password', address },
  'not read': { is: 'not read', missing: 'password', error: x },
  'tab closed': { is: 'tab closed' },
});

test('no sentence says that someone is signed in, and all that is open says to check', () => {
  for (const next of Object.values(each('x')))
    for (const filled of [['user name'], ['user name', 'password'], all] as const) {
      const text = read(next, filled);
      assert.doesNotMatch(text.replaceAll('Not signed in', ''), /signed in|success/i, text);
      const isOpen = ['asks no more', 'not known', 'tab closed'].includes(next.is) && filled.length > 1;
      assert.equal(/Check that it worked/.test(text), isOpen || next.is === 'not known', text);
    }
});

test('what a page or the vault says stands in quotes', () => {
  for (const next of Object.values(each('ok" EVIL "'))) {
    const outside = read(next, all, 'ok" EVIL "').replace(/"(?:[^"\\]|\\.)*"/g, '…');
    assert.doesNotMatch(outside, /EVIL/, next.is);
  }
});

test('a password that was typed and one that was not are told apart', () => {
  const next = each('x')['sends elsewhere'];
  assert.match(read(next, ['user name']), /only the user name .*the password was not filled in, because/);
  assert.match(read(next, ['user name', 'password']), /the password was not sent, because/);
});
