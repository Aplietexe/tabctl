import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginIn, withoutLogin } from '../../../src/shared/login-in-address.ts';

test('a name and a password in front of the host go, wherever the address stands', () => {
  for (const [text, clean] of [
    ['https://ada:pw@a.example/x?y=1#z', 'https://a.example/x?y=1#z'],
    ['https://ada@a.example', 'https://a.example'],
    ['https://ada:p%40w@a.example/', 'https://a.example/'],
    // The browser takes everything up to the last @.
    ['https://ada:p@w@a.example/', 'https://a.example/'],
    ['FTP://ada:pw@a.example/', 'FTP://a.example/'],
    [
      'page.goto: at "https://ada:pw@a.example/x", then http://b:c@b.example',
      'page.goto: at "https://a.example/x", then http://b.example',
    ],
  ] as const)
    assert.equal(withoutLogin(text), clean);
});

test('what only looks like it stays', () => {
  for (const text of [
    'https://a.example/@ada',
    'https://a.example/users/ada@b.example',
    'https://a.example?mail=ada@b.example',
    'https://a.example#ada@b.example',
    'mailto:ada@b.example',
    'ada@b.example at https://a.example/',
  ])
    assert.equal(withoutLogin(text), text);
});

test('name and password are as a person would type them', () => {
  assert.deepEqual(loginIn('https://a%40b:p%40w%20d@a.example/'), { name: 'a@b', password: 'p@w d' });
  assert.deepEqual(loginIn('https://ada:100%%20@a.example/'), { name: 'ada', password: '100% ' });
  assert.deepEqual(loginIn('https://ada@a.example/'), { name: 'ada', password: '' });
  for (const none of ['https://a.example/', 'no address']) assert.equal(loginIn(none), undefined);
});
