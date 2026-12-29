import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { compile, failedAt, lineOf, messageOf, withoutText } from '../../../src/program/scripts/code.ts';
import { namesUsed } from '../../../src/program/scripts/used.ts';
import { write } from '../../../src/shared/answer.ts';
import { sayJob } from '../../../src/shared/facts/job.ts';
import type { JobId } from '../../../src/shared/names.ts';
import { Secrets } from '../../../src/shared/secrets.ts';

const job = 'x1' as JobId;
async function failing(text: string): Promise<{ line: number | undefined; code: string | undefined; error: unknown }> {
  try {
    await compile({ job, text }, ['sleep'])((ms: number) => new Promise((next) => setTimeout(next, ms)))();
  } catch (error) {
    const at = lineOf({ job, text }, error);
    return { line: at?.number, code: at?.code, error };
  }
  throw new Error('It did not fail.');
}

void describe('an error names the line that the agent wrote', () => {
  const CASES: Readonly<Record<string, readonly [text: string, line: number]>> = {
    'in an expression': ['nothing.there()', 1],
    'at the start of an expression below a remark': ['// first\nnothing.there(\n1)', 2],
    'in a long expression': ['[1, 2].map((x) =>\n  x.no.no)', 2],
    'after waiting': ['const a = 1;\nawait sleep(1);\n\n  null.x', 4],
    'in a function that is called later': ['const f = () => {\n  throw new Error("x");\n};\nawait sleep(1);\nf()', 2],
    'where it cannot be read': ['const a = 1;\nconst b = ;\nreturn a', 2],
    'where something is missing at the end': ['for (const a of [1]) {\n  a;', 2],
  };
  for (const [name, [text, line]] of Object.entries(CASES))
    void test(name, async () => {
      const found = await failing(text);
      assert.deepEqual([found.line, found.code], [line, text.split('\n')[line - 1]?.trim()]);
    });
  void test('and none if it comes from elsewhere', () => {
    assert.equal(lineOf({ job, text: 'x' }, new Error('ours')), undefined);
    assert.equal(lineOf({ job, text: 'x' }, 'not even an error'), undefined);
  });
  void test('a long line shows the failing call after hiding what was typed or marked secret', async () => {
    const secrets = new Secrets();
    const key = 'private'.repeat(48);
    secrets.mark(key);
    const text = `  const start = "${'x'.repeat(300)}"; const k = "${key}"; missing.writeFile(); await page.fill('#pw', 'untyped'); /*${'y'.repeat(300)}*/`;
    const excerpt = (error: unknown) => {
      const facts = sayJob({ about: 'job', is: 'failed', at: failedAt({ job, text }, error), error: undefined });
      const [part] = write(facts, (s) => secrets.clean(s, 'all'));
      return part && 'line' in part ? part.line : '';
    };
    const shown = excerpt((await failing(text)).error);
    assert.match(shown, /hidden, 336 characters.*missing\.writeFile.*hidden, 7 characters/);
    assert.doesNotMatch(shown, /private|untyped|const start/);
    const syntax = Object.assign(new SyntaxError(), { stack: `job-${job}:1\n${text}\n^` });
    assert.match(excerpt(syntax), /line 1: "const start.*cut short/);
  });
  void test('what is no error has none, and that is said', () => {
    assert.equal(failedAt({ job, text: 'x' }, 'a text'), 'threw no Error');
    assert.equal(failedAt({ job, text: 'x' }, new Error('ours')), undefined);
  });
});

void describe('a new tab is made only for a script that uses it', () => {
  const YES = [
    'page.title()',
    'await page.goto(x)',
    '// says page\nlook(page)',
    '`${await page.title()}`',
    // Its own name for it is another one.
    'const { page: current } = { page }; return current.title()',
    'const f = (page) => page.x; return f(page)',
    'for (const page of []) page.close(); page.title()',
    'const all = () => () => ({ page })',
    'class A { first = page }',
    'return typeof page',
    'const x = /"/; page.title(); /"/',
    // Nobody can know, and an empty tab is better than one that is missing.
    'eval(text)',
  ];
  const NO = [
    "open('https://a.b/page')",
    'const page = await open(x); page.click(y)',
    "const [page] = await Promise.all([open(a)]); await page.click('b')",
    'const { tab: page = 1 } = await tabs(); page.x',
    'const f = (page) => page.title(); return f(await open(x))',
    '/* page */ tabs()',
    'const p = await open(x); return p.page',
    'return `page`',
    'return { page: 1 }',
    'try { open(x) } catch (page) { log(page) }',
    'page: for (;;) break page',
  ];
  const used = (text: string) => namesUsed(compile({ job, text }, ['page', 'open', 'tabs', 'log'])())?.has('page');
  for (const text of YES) void test(`it does: ${text}`, () => assert.equal(used(text), true));
  for (const text of NO) void test(`it does not: ${text}`, () => assert.equal(used(text), false));
  void test('and nothing of it runs to find out', () => {
    const run = compile({ job, text: 'log(page)' }, ['page', 'log']);
    assert.deepEqual([...(namesUsed(run()) ?? [])].sort(), ['log', 'page']);
  });
});

void test('what is said of an error', () => {
  assert.equal(messageOf(new TypeError('no')), 'TypeError: no');
  assert.equal(messageOf(new Error('page.click: \u001b[2mfar\u001b[22m')), 'page.click: far');
  assert.equal(messageOf(''), '');
  assert.equal(messageOf({ a: 1 }), 'Thrown: { a: 1 }');
  assert.equal(messageOf(new Error('')), 'an error without a message');
});

void test('of a page marked secret an error tells its kind and what was asked, and no word of its text', () => {
  const made = (name: string, text: string): Error => Object.assign(new Error(text), { name });
  const click = made('TimeoutError', 'locator.click: Timeout 10ms exceeded.\nCall log:\n  <b>the KEY</b>');
  assert.deepEqual(withoutText(click), { kind: 'TimeoutError', call: 'locator.click' });
  const errors = [
    [made('Error', 'page.goto: net::ERR_NAME_NOT_RESOLVED at https://x/?key=KEY'), 'Error', 'page.goto'],
    [made('Error', 'page.$$eval: Error: the KEY'), 'Error', 'page.$$eval'],
    [made('KEY', 'KEY.KEY: x'), 'Error', undefined],
    [new TypeError('the KEY: x'), 'TypeError', undefined],
    ['the KEY', 'something that is no Error', undefined],
  ] as const;
  for (const [error, kind, call] of errors) assert.deepEqual(withoutText(error), { kind, call });
});
