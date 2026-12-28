import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { Page } from 'playwright-core';
import type { Field, Look } from '../../../src/page/login.ts';
import type { Browser } from '../../../src/program/browser.ts';
import { isReady, outcome, type Progress, type Shown, turnIn } from '../../../src/program/login/progress.ts';
import { Watch } from '../../../src/program/login/watch.ts';
import type { LoginField } from '../../../src/shared/facts/login.ts';

const URL = 'https://uni.example/login';
const may = (address: string): boolean => address.startsWith('https://uni.example');
const field = (autocomplete: string, type = 'text', isEmpty = true): Field => ({
  type,
  autocomplete,
  words: '',
  longest: -1,
  isEmpty,
  isReadOnly: false,
  isFaint: false,
  form: 0,
});
const USER = field('username');
const PASSWORD = field('current-password', 'password');
const CODE = field('one-time-code');
const look = (fields: readonly Field[], more: Partial<Look> = {}): Look => ({
  document: 'first',
  origins: ['https://uni.example'],
  title: 'A page',
  isLoading: false,
  size: 10,
  fields,
  forms: [{ words: '', sendsTo: undefined }],
  says: [],
  enters: 0,
  leaves: 0,
  ...more,
});
const shown = (of: Look, more: Partial<Shown> = {}): Shown => ({
  address: URL,
  top: of,
  places: of.origins.every(may) ? [{ look: of }] : [],
  quietMs: 60_000,
  isBusy: false,
  isSilent: false,
  ...more,
});
const NOTHING: Progress = { filled: new Set(), sent: new Set(), before: undefined, addresses: new Set() };
const after = (...sent: readonly LoginField[]): Progress => ({
  filled: new Set(sent),
  sent: new Set(sent),
  before: { document: 'first', says: ['Old message'] },
  addresses: new Set([URL]),
});
const next = (of: Look, progress: Progress): string =>
  turnIn(shown(of), progress)
    ?.parts.map(({ field: name, at }) => `${name} ${at.join()}`)
    .join(', ') ?? 'nothing';

const turns: readonly [why: string, fields: readonly Field[], progress: Progress, wants: string][] = [
  ['all at once', [USER, PASSWORD, CODE], NOTHING, 'user name 0, password 1, code 2'],
  ['the first step', [USER], NOTHING, 'user name 0'],
  ['the second step', [PASSWORD], after('user name'), 'password 0'],
  ['the user name is asked for again', [USER], after('user name'), 'nothing'],
  ['both after the user name was sent', [USER, PASSWORD], after('user name'), 'user name 0, password 1'],
  [
    'both, and the page knows the user name',
    [field('username', 'text', false), PASSWORD],
    after('user name'),
    'password 1',
  ],
  ['a password is never sent twice', [USER, PASSWORD], after('user name', 'password'), 'nothing'],
  ['the code after the password', [CODE], after('user name', 'password'), 'code 0'],
  ['the same form again, with a code that is not saved', [PASSWORD, CODE], after('password'), 'nothing'],
  ['a code is never sent twice', [CODE], after('password', 'code'), 'nothing'],
];
for (const [why, fields, progress, wants] of turns)
  test(`what is typed next: ${why}`, () => assert.equal(next(look(fields), progress), wants));

test('the part with the password comes first, wherever it is', () => {
  const parts = [look([USER]), look([USER, PASSWORD], { document: 'frame' })].map((one) => ({ look: one }));
  assert.equal(turnIn(shown(look([]), { places: parts }), NOTHING)?.place.look.document, 'frame');
});

test('typing waits until the page stands still, but not for ever', () => {
  const ready = (of: Look, quietMs: number, waited: number): boolean => {
    const now = shown(of, { quietMs });
    const turn = turnIn(now, NOTHING);
    assert.ok(turn);
    return isReady(turn, now, waited);
  };
  const [both, user] = [look([USER, PASSWORD]), look([USER])];
  assert.deepEqual([ready(both, 0, 50), ready(both, 150, 50)], [false, true]);
  assert.deepEqual([ready(user, 150, 50), ready(user, 600, 50)], [false, true], 'the password may still come');
  const loading = look([USER, PASSWORD], { isLoading: true });
  assert.deepEqual([ready(loading, 1_000, 1_000), ready(loading, 1_000, 4_000)], [false, true]);
  assert.equal(ready(both, 0, 11_000), true, 'a page that never stands still');
});

const evil = { origins: ['https://evil.example'] };
const both = after('user name', 'password');
const onlyUser = after('user name');
type Row = readonly [why: string, now: Shown, progress: Progress, waited: number, is: string | undefined];
const outcomes: readonly Row[] = [
  ['nothing to fill in', shown(look([])), NOTHING, 3_500, 'no field'],
  ['no answer yet', shown(look([]), { top: undefined, places: [], isSilent: true }), NOTHING, 11_000, undefined],
  ['never an answer', shown(look([]), { top: undefined, places: [], isSilent: true }), NOTHING, 21_000, 'no answer'],
  ['a frame does not answer: the fields can be in it', shown(look([]), { isSilent: true }), NOTHING, 11_000, undefined],
  ['a frame never answers', shown(look([]), { isSilent: true }), NOTHING, 21_000, 'no answer'],
  ['nothing yet', shown(look([]), { quietMs: 500 }), NOTHING, 500, undefined],
  ['inside', shown(look([], { document: 'second' })), both, 2_000, 'asks no more'],
  ['inside, but it still changes', shown(look([]), { quietMs: 200 }), both, 2_000, undefined],
  ['its server has not answered yet', shown(look([]), { isBusy: true }), both, 2_000, undefined],
  ['its server never answers', shown(look([]), { isBusy: true }), both, 16_000, 'not known'],
  [
    'the page never answers',
    shown(look([]), { top: undefined, places: [], isSilent: true }),
    both,
    16_000,
    'not known',
  ],
  ['the same password again', shown(look([PASSWORD], { document: 'second' })), both, 2_000, 'still asks'],
  ['the code again', shown(look([CODE], { document: 'second' })), after('password', 'code'), 2_000, 'still asks'],
  ['it stood still for long before Enter, and may still answer', shown(look([PASSWORD])), both, 700, undefined],
  ['the user name again', shown(look([USER])), onlyUser, 4_000, 'still asks'],
  ['no password came', shown(look([])), onlyUser, 6_000, 'asks no more'],
  ['a password may still come', shown(look([]), { quietMs: 2_000 }), onlyUser, 2_000, undefined],
  ['back at the first step', shown(look([USER])), both, 2_000 + 3_000, 'still asks'],
  [
    'inside, where it asks for someone else',
    shown(look([USER], { document: 'second' }), { address: 'https://uni.example/friends' }),
    both,
    2_000,
    'asks no more',
  ],
  ['to another site, inside', shown(look([], evil)), both, 2_000, 'asks no more'],
  ['to another site after the user name', shown(look([PASSWORD], evil)), onlyUser, 2_000, 'moved away password'],
  ['to another site for the code', shown(look([CODE], evil)), both, 2_000, 'moved away code'],
  ['to another site, still on its way', shown(look([], evil), { quietMs: 300 }), onlyUser, 2_000, undefined],
];
for (const [why, now, progress, waited, is] of outcomes)
  test(`what came of it: ${why}`, () => {
    const got = outcome(now, progress, waited, may);
    const said =
      typeof got === 'object' && 'missing' in got ? `${got.is} ${got.missing}` : typeof got === 'object' ? got.is : got;
    assert.equal(said, is);
  });

test('a slow reply cannot prove the page was quiet while the next step was appearing', async (t) => {
  t.mock.timers.enable({ apis: ['Date'] });
  const frame = { url: () => URL };
  const page = Object.assign(new EventEmitter(), { url: frame.url, mainFrame: () => frame, frames: () => [frame] });
  const browser = { findIn: async () => ({ evaluate: async () => look([]), dispose() {} }) };
  const watch = new Watch(page as unknown as Page, browser as unknown as Browser);
  t.after(() => watch.end());
  await watch.look(may);
  const request = { resourceType: () => 'fetch' };
  page.emit('request', request);
  t.mock.timers.tick(2_500);
  page.emit('requestfinished', request);
  t.mock.timers.tick(500);
  const reading = watch.look(may);
  t.mock.timers.tick(550);
  assert.equal(outcome(await reading, both, 3_000, may), undefined);
  assert.deepEqual(outcome(await watch.look(may), both, 3_550, may), {
    is: 'asks no more',
    address: URL,
    title: 'A page',
  });
});

test('of the messages of a page only the new ones are told', () => {
  const says = (messages: readonly string[]) =>
    outcome(shown(look([PASSWORD], { says: messages }), { quietMs: 400 }), both, 1_000, may);
  assert.deepEqual(says(['Old message', 'Wrong password']), { is: 'still asks', says: 'Wrong password' });
  assert.equal(says(['Old message']), undefined, 'it may still be on its way');
  assert.deepEqual(outcome(shown(look([PASSWORD], { says: ['Old message'] })), both, 5_000, may), {
    is: 'still asks',
    says: 'Old message',
  });
});
