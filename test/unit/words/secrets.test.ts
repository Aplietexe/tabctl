import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import type { TabId } from '../../../src/shared/names.ts';
import { Secrets } from '../../../src/shared/secrets.ts';

const here = 812 as TabId;
const elsewhere = 930 as TabId;
const knowing = (...passwords: string[]) => {
  const secrets = new Secrets();
  for (const password of passwords) secrets.typed(password, here);
  return secrets;
};

test('a password of 8 characters or more is taken out everywhere, a shorter one where it was typed', () => {
  const secrets = knowing('correct horse', 'kitten', 'dog');
  const text = 'correct horse, kittens and a dog, not a doggy bag or hotdog';
  assert.equal(
    secrets.clean(text, [elsewhere]),
    '(hidden, 13 characters), kittens and a dog, not a doggy bag or hotdog',
  );
  assert.equal(
    secrets.clean(text, [elsewhere, here]),
    '(hidden, 13 characters), (hidden, 6 characters)s and a (hidden, 3 characters), not a doggy bag or hotdog',
  );
});

test('eight is long enough to be unmistakable, seven is not, and spaces do not count', () => {
  assert.equal(knowing('12345678').clean('a12345678b', []), 'a(hidden, 8 characters)b');
  assert.equal(knowing('1234567').clean('a1234567b', []), 'a1234567b');
  assert.equal(knowing('   the   ').clean('the end of the day', []), 'the end of the day');
});

test('a tiny password is found where it stands alone, also in an address and in JSON', () => {
  const secrets = knowing('ab1');
  const cases: [string, string][] = [
    ['PIN: ab1.', 'PIN: #.'],
    ['ab1', '#'],
    ['?pin=ab1&x', '?pin=#&x'],
    ['a%20ab1%20b', 'a%20#%20b'],
    ['{"a":"x\\nab1"}', '{"a":"x\\n#"}'],
    ['cab1n, ab12, éab1', 'cab1n, ab12, éab1'],
  ];
  for (const [text, want] of cases)
    assert.equal(secrets.clean(text, [here]).replaceAll('(hidden, 3 characters)', '#'), want);
});

test('what an agent marked is taken out everywhere, however short', () => {
  const secrets = new Secrets();
  secrets.mark('key');
  assert.equal(secrets.clean('monkeys', []), 'mon(hidden, 3 characters)s');
});

test('a password typed key by key does not take its first letters out of every sentence', () => {
  const secrets = knowing(...'apples and pears'.split('').map((_, i, all) => all.slice(0, i + 1).join('')));
  assert.equal(
    secrets.clean('a page about app and apples and pears', [here]),
    'a page about app and (hidden, 16 characters)',
  );
  // Typed twice, the second time one longer: both were passwords.
  const two = knowing('dogs', 'x', 'dogs1');
  assert.equal(two.clean('dogs, dogs1', [here]), '(hidden, 4 characters), (hidden, 5 characters)');
});

test('also when two agents type theirs at the same time, key by key', () => {
  const secrets = new Secrets();
  for (let i = 1; i <= 9; i++) {
    secrets.typed('sunflower'.slice(0, i), here);
    secrets.typed('apple pie'.slice(0, i), elsewhere);
  }
  for (const tab of [here, elsewhere])
    assert.equal(secrets.clean('an apple is a sun', [tab]), 'an apple is a sun', `in the tab ${tab}`);
  assert.equal(secrets.clean('sunflower, apple pie', []), '(hidden, 9 characters), (hidden, 9 characters)');
});

test('also when each key is told twice, by one long after the other, and the field is read meanwhile', () => {
  const typed = Array.from('apple pie', (_, i) => 'apple pie'.slice(0, i + 1));
  for (const late of [0, 1, 4, 9]) {
    const secrets = new Secrets();
    for (let i = 0; i < typed.length + late; i++) {
      secrets.typed(typed[i] ?? '', here, 'page');
      secrets.typed(typed[i] ?? 'apple pie', here, 'reading');
      secrets.typed(typed[i - late] ?? '', here, 'browser');
    }
    assert.equal(secrets.clean('an app, a pie, apple pie', [here]), 'an app, a pie, (hidden, 9 characters)', `${late}`);
  }
});

/** Ways to write a text down, each with somebody else's encoder. */
const writings: readonly [string, (text: string) => string][] = [
  ['as it is', (t) => t],
  ['JSON', (t) => JSON.stringify({ t })],
  ['JSON in JSON', (t) => JSON.stringify(JSON.stringify([t]))],
  [
    'JSON as Python writes it',
    (t) => JSON.stringify(t).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`),
  ],
  ['part of an address', encodeURIComponent],
  ['a whole address', (t) => new URL(`https://a.example/?q=${t.replace(/[#&]/g, encodeURIComponent)}`).href],
  ['a form', (t) => new URLSearchParams({ t }).toString()],
  ['an address in an address', (t) => encodeURIComponent(`https://a.example/?q=${encodeURIComponent(t)}`)],
  ['HTML', (t) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)],
  ['HTML with names', (t) => t.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')],
  [
    "Playwright's view",
    (t) =>
      t
        .replace(/[\u200b\u00ad]/g, '')
        .trim()
        .replace(/\s+/g, ' '),
  ],
];
// No tabs: a browser takes them out of an address, and nobody can type one into a field.
const tricky = fc.constantFrom(
  '\\',
  '"',
  "'",
  '&',
  '<',
  '%',
  '+',
  ' ',
  '  ',
  '/',
  '#',
  'é',
  'ß',
  '€',
  '😀',
  '\u200b',
  '%20',
  '\\n',
  '&amp;',
  '.*',
  '(',
  '$&',
  'a',
  '1',
);
const password = fc
  .array(fc.oneof(tricky, fc.string({ minLength: 1, maxLength: 3 })), { minLength: 4, maxLength: 16 })
  .map((pieces) => pieces.join(''))
  .filter((text) => text.replace(/[\u200b\u00ad]/g, '').trim().length >= 8);

test('a password is found however it is written down', async () => {
  await fc.assert(
    fc.property(
      password,
      fc.constantFrom(...writings),
      fc.string(),
      fc.string(),
      (secret, [, write], before, after) => {
        const secrets = knowing(secret);
        const text = `${before} ${write(secret)} ${after}`;
        const clean = secrets.clean(text, []);
        assert.match(clean, new RegExp(`\\(hidden, \\d+ characters\\)`));
        assert.ok(!clean.includes(write(secret)), clean);
        assert.ok(secrets.holds(text));
        assert.equal(secrets.clean(clean, []), clean, 'cleaning again changes nothing');
      },
    ),
    { numRuns: Number(process.env['RUNS'] ?? 500) },
  );
});

test('characters that show nothing hide no password, wherever they are in it', () => {
  const shown = '(hidden, # characters)';
  const clean = (password: string, text: string) => knowing(password).clean(text, []).replace(/\d+/, '#');
  assert.equal(clean('correct \u200b horse', 'say correct horse'), `say ${shown}`);
  assert.equal(clean('correct \u200b horse', 'q=correct+%E2%80%8B+horse'), `q=${shown}`);
  assert.equal(clean('\u200b correcthorse\u00ad ', 'correcthorse'), shown);
  assert.equal(knowing('\u200b'.repeat(9)).clean('all of this stays', [here]), 'all of this stays');
  assert.equal(knowing(`the${'\u200b'.repeat(9)}`).clean('the end', []), 'the end');
});

test('one that starts inside another, or inside itself, leaves nothing behind', () => {
  assert.equal(knowing('11111111').clean('x111111111111x', []), 'x(hidden, 12 characters)x');
  assert.equal(knowing('12345678', '567890-+').clean('x1234567890-+x', []), 'x(hidden, 12 characters)x');
  assert.equal(knowing('12345678', '345678').clean('x12345678x', [here]), 'x(hidden, 8 characters)x');
});

test('nothing of any password is left when they overlap or repeat', async () => {
  const letters = fc.string({ unit: fc.constantFrom('a', 'b'), minLength: 8, maxLength: 12 });
  await fc.assert(
    fc.property(
      fc.array(letters, { minLength: 1, maxLength: 4 }),
      fc.string({ unit: fc.constantFrom('a', 'b', 'c'), maxLength: 80 }),
      (passwords, text) => {
        const covered = new Set<number>();
        for (const p of passwords)
          for (let at = text.indexOf(p); at >= 0; at = text.indexOf(p, at + 1))
            for (let i = 0; i < p.length; i++) covered.add(at + i);
        const left = text
          .split('')
          .filter((_, i) => !covered.has(i))
          .join('');
        assert.equal(
          knowing(...passwords)
            .clean(text, [])
            .replace(/\(hidden, \d+ characters\)/g, ''),
          left,
        );
      },
    ),
    { numRuns: 500 },
  );
});

test('text without a password comes back as it was', async () => {
  const secrets = knowing('correct horse', 'kitten');
  await fc.assert(
    fc.property(fc.string({ unit: 'binary' }), (text) => assert.equal(secrets.clean(text, [here]), text)),
  );
  assert.ok(!secrets.holds('nothing here'));
});

test('they survive the hand-over to a new program', () => {
  const old = knowing('correct horse', 'dog');
  old.mark('key');
  const next = knowing('kitten');
  next.import(old.export());
  const text = 'correct horse dog monkey kitten';
  assert.equal(next.clean(text, [here]).replaceAll(/\(hidden, \d+ characters\)/g, '#'), '# # mon# #');
  assert.equal(next.clean(text, [elsewhere]).replaceAll(/\(hidden, \d+ characters\)/g, '#'), '# dog mon# kitten');
  for (const bad of ['{}', '[["a",[1]]]', '[{"text":1,"tabs":"all"}]', '[{"text":"a","tabs":["x"]}]', 'x'])
    assert.throws(() => next.import(bad));
});

test('a big answer and many passwords take no time worth mentioning', () => {
  const secrets = knowing(
    ...Array.from({ length: 50 }, (_, i) => `password number ${i}`),
    '++ ++ ++ ++ ++',
    '\\\\\\\\"\\\\\\\\"',
  );
  const text = `${'+'.repeat(20_000)}${'\\'.repeat(20_000)}${'some text of a page 1234 '.repeat(20_000)}password number 7`;
  const start = performance.now();
  assert.ok(secrets.clean(text, []).endsWith('(hidden, 17 characters)'));
  const took = performance.now() - start;
  assert.ok(took < 3000, `${took} ms`);
});
