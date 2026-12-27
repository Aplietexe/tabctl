import assert from 'node:assert/strict';
import test from 'node:test';
import type { Field, Look } from '../../../src/page/login.ts';
import { whatIsAsked } from '../../../src/program/login/form.ts';

const field = (words: string, more: Partial<Field> = {}): Field => ({
  type: 'text',
  autocomplete: '',
  words,
  longest: -1,
  isEmpty: true,
  isReadOnly: false,
  isFaint: false,
  form: 0,
  ...more,
});
const secret = (words: string, more: Partial<Field> = {}): Field => field(words, { type: 'password', ...more });
const page = (fields: readonly Field[], ...forms: readonly string[]): Look => ({
  document: 'd',
  origins: ['https://uni.edu'],
  title: '',
  isLoading: false,
  size: 100,
  says: [],
  enters: 0,
  leaves: 0,
  fields,
  forms: (forms.length ? forms : ['sign in']).map((words) => ({ words, sendsTo: undefined })),
});

type Want = { user?: number; password?: number; code?: readonly number[] };
const check = (look: Look, want: Want, after?: 'password'): void =>
  assert.deepEqual(whatIsAsked(look, after), {
    user: want.user,
    password: want.password,
    code: want.code ?? [],
  });

const loose = { form: -1 };
const cases: readonly [why: string, look: Look, want: Want, after?: 'password'][] = [
  ['user and password', page([field('email'), secret('password')]), { user: 0, password: 1 }],
  ['no words at all', page([field(''), secret('')]), { user: 0, password: 1 }],
  ['without a form', page([field('usuario', loose), secret('clave', loose)]), { user: 0, password: 1 }],
  ['the user outside the form of the password', page([field('e-mail', loose), secret('')]), { user: 0, password: 1 }],
  ['only the user, first of several steps', page([field('identifier', { type: 'email' })]), { user: 0 }],
  ['only the password, the user is shown as text', page([secret('enter password')]), { password: 0 }],
  ['a password that is shown', page([field('user'), field('password show')]), { user: 0, password: 1 }],
  [
    'a hidden user next to the password, for password managers',
    page([field('', { autocomplete: 'username', isFaint: true }), secret('password')]),
    { password: 1 },
  ],
  ['a field that no person sees', page([field('user'), secret('password', { isFaint: true })]), {}],
  [
    'a search above the login',
    page([field('search', { type: 'search', form: 1 }), field('login'), secret('')], 'log in', 'search'),
    { user: 1, password: 2 },
  ],
  ['only a search', page([field('search users', { type: 'search' })], 'search'), {}],
  ['the address for a newsletter', page([field('your e-mail', { type: 'email' })], 'newsletter subscribe'), {}],
  ['a form to write to someone', page([field('name'), field('e-mail'), field('subject')], 'contact send'), {}],
  [
    'making an account next to signing in',
    page(
      [field('email', { form: 1 }), secret('password', { form: 1 }), field('email'), secret('password')],
      'log in',
      'create account sign up',
    ),
    { user: 2, password: 3 },
  ],
  ['making an account', page([field('email'), secret('password'), secret('confirm password')], 'register'), {}],
  ['two passwords without a word', page([field('email'), secret('a'), secret('b')]), {}],
  [
    'making an account, as the page says itself',
    page([field('email'), secret('password', { autocomplete: 'new-password' })]),
    {},
  ],
  [
    'changing a password',
    page([secret('current password'), secret('new password'), secret('confirm new password')], 'save'),
    { password: 0 },
  ],
  ['typing it again before something important', page([secret('confirm your password')], 'continue'), { password: 0 }],
  [
    'a code next to the password',
    page([field('user'), secret('password'), field('one-time code')]),
    { user: 0, password: 1, code: [2] },
  ],
  ['a code alone', page([field('', { autocomplete: 'one-time-code' })]), { code: [0] }],
  ['a code in a password field', page([secret('verification code')]), { code: [0] }],
  [
    'a code behind drawn boxes',
    page([field('', { autocomplete: 'one-time-code', isFaint: true, longest: 6 })]),
    { code: [0] },
  ],
  [
    'six boxes',
    page(Array.from({ length: 6 }, (_, index) => field(`digit ${index + 1}`, { longest: 1 }))),
    { code: [0, 1, 2, 3, 4, 5] },
  ],
  [
    'six boxes that only the first says something about',
    page([field('one-time code', { longest: 1 }), ...Array.from({ length: 5 }, () => field('', { longest: 1 }))]),
    { code: [0, 1, 2, 3, 4, 5] },
  ],
  [
    'six boxes of the kind password',
    page(Array.from({ length: 6 }, () => secret('', { longest: 1 }))),
    { code: [0, 1, 2, 3, 4, 5] },
  ],
  ['only "code", nothing was sent', page([field('code')], 'ok'), {}],
  ['only "code", the password was sent', page([field('code')], 'ok'), { code: [0] }, 'password'],
  ['a code for a discount', page([field('promo code')], 'apply'), {}, 'password'],
  ['a one-time code by text message', page([field('sms code')], 'verify'), { code: [0] }],
];
for (const [why, look, want, after] of cases) test(why, () => check(look, want, after));
