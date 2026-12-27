// What a script gave to be typed, in the error of that call and in the line of the script that an answer quotes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineWithout, typedIn, withoutTyped } from '../../../src/program/scripts/typed.ts';

const PASSWORD = '7dtb3 "dm$&gy8';
class Part {
  readonly _connection = {};
  readonly _type: string;
  constructor(type: string) {
    this._type = type;
  }
}
const real = (kind: string): object => new Part(kind);

test('a text to be typed is one in whatever call, and where to type it is none', () => {
  const calls = [
    ['Page', 'fill', '#secret', PASSWORD],
    ['Frame', 'type', '#secret', PASSWORD, { delay: 1 }],
    ['Locator', 'pressSequentially', PASSWORD],
    ['ElementHandle', 'fill', PASSWORD],
    ['Keyboard', 'type', PASSWORD],
    ['Keyboard', 'insertText', PASSWORD],
    ['Dialog', 'accept', PASSWORD],
  ] as const;
  for (const [kind, name, ...given] of calls)
    assert.equal(typedIn({ real: real(kind), name, given }), PASSWORD, `${kind}.${name}`);
  for (const [name, ...given] of [['click', '#secret'], ['type'], ['accept'], ['fill', '#secret']] as const)
    assert.equal(typedIn({ real: real('Page'), name, given }), undefined, name);
});

test('its error has the length in place of the text, each time that Playwright says it', () => {
  const log = `  - elementHandle.type("${PASSWORD}")\n  2 × fill("${PASSWORD}")`;
  const error = Object.assign(new Error(`locator.type: Timeout\nCall log:\n${log}`), { log: [log] });
  const clean = withoutTyped(error, { real: real('Locator'), name: 'type', given: [PASSWORD] }, PASSWORD);
  assert.equal(clean, error);
  const told = '  - elementHandle.type("(hidden, 14 characters)")\n  2 × fill("(hidden, 14 characters)")';
  assert.equal(error.message, `locator.type: Timeout\nCall log:\n${told}`);
  assert.doesNotMatch(`${error.stack} ${JSON.stringify(error)}`, /7dtb3/);
});

test('the name of a key stays in its error, and what is no key does not', () => {
  const press = (key: string, says: string): string => {
    const error = new Error(says);
    withoutTyped(error, { real: real('Page'), name: 'press', given: ['#a', key] }, key);
    return error.message;
  };
  assert.equal(press('Enter', 'elementHandle.press("Enter")'), 'elementHandle.press("Enter")');
  assert.equal(
    press('ab+cde', 'Unknown key: "cde"\n - elementHandle.press("ab+cde")'),
    'Unknown key: "(hidden, 3 characters)"\n - elementHandle.press("(hidden, 6 characters)")',
  );
});

test('the line that is quoted is without what was typed, and still says where', () => {
  const LINES = [
    [`await page.fill('#pw', PW)`, `await page.fill('#pw', PW)`],
    // Not typed yet: something before it failed.
    [
      `await page.click('#x'); await page.fill('#pw', 'a\\'b')`,
      `await page.click('#x'); await page.fill('#pw', 'HIDDEN 3')`,
    ],
    [`await page.fill("#pw", "abcdefghi", { timeout: 1 })`, `await page.fill("#pw", "HIDDEN 9", { timeout: 1 })`],
    ['await page.locator("#pw").pressSequentially(`abc`)', 'await page.locator("#pw").pressSequentially(`HIDDEN 3`)'],
    // Typed by its name, and it stands somewhere else in the line.
    [
      `const PW = ${JSON.stringify(PASSWORD)}; await page.fill('#pw', PW)`,
      `const PW = "HIDDEN 14"; await page.fill('#pw', PW)`,
    ],
    [`const [, p] = ${JSON.stringify(`ada:${PASSWORD}`)}.split(':')`, `const [, p] = "ada:HIDDEN 14".split(':')`],
    // Nor was this one, and the field or the text has a name.
    [
      `const at = '#pw'; await page.click('#x'); await page.fill(at, 'abcdefghi')`,
      `const at = '#pw'; await page.click('#x'); await page.fill(at, 'HIDDEN 9')`,
    ],
    [
      `const [a, key] = ['#pw', 1], me = { name: 'ada', key: 'abcdefghi' }; await page.fill(a, me.key)`,
      `const [a, key] = ['#pw', 1], me = { name: 'ada', key: 'HIDDEN 9' }; await page.fill(a, me.key)`,
    ],
    // Several calls in one line, of which each may be the one that never came about.
    [
      `await Promise.all([page.locator('#pw').fill('Abc42'), page.fill('#user', 'Ada')])`,
      `await Promise.all([page.locator('#pw').fill('HIDDEN 5'), page.fill('#user', 'HIDDEN 3')])`,
    ],
    [
      `await Promise.all([page.fill(where(1, ')'), 'Abc42', { timeout: 1 }), page.locator('#user').fill('Ada')])`,
      `await Promise.all([page.fill(where(1, ')'), 'HIDDEN 5', { timeout: 1 }), page.locator('#user').fill('HIDDEN 3')])`,
    ],
    ['await field.fill(late ? "Abc42" : `Abc${1}`)', 'await field.fill(late ? "HIDDEN 5" : `HIDDEN 7`)'],
    ['const pw = "Abc42"; await page.fill(byId(field), pw)', 'const pw = "HIDDEN 5"; await page.fill(byId(field), pw)'],
    [`const pw = 'Abc42'; await field.fill(pw.trim())`, `const pw = 'HIDDEN 5'; await field.fill(pw.trim())`],
    [`await page.fill('#pw', 'Abc42', patient)`, `await page.fill('#pw', 'HIDDEN 5', patient)`],
    // One that begins like what was typed.
    [`await page.fill('#pw', 'to-Abc42')`, `await page.fill('#pw', 'HIDDEN 8')`],
    // A short word can stand there for another reason.
    [
      `await page.fill('#to', 'to'); await page.click('#to')`,
      `await page.fill('#to', 'HIDDEN 2'); await page.click('#to')`,
    ],
  ] as const;
  for (const [line, told] of LINES)
    assert.equal(
      lineWithout(line, new Set([PASSWORD, 'to'])),
      told.replace(/HIDDEN (\d+)/g, '(hidden, $1 characters)'),
    );
  const [line, rest] = [
    `const key = await ask('x') ?? '', word = 'abcdefghi';`,
    `await page.fill(\n  '#pw',\n  word\n);`,
  ];
  assert.equal(
    lineWithout(line, new Set(), `${line}\n${rest}`),
    line.replace('abcdefghi', '(hidden, 9 characters)'),
    'it is typed in another line',
  );
});
