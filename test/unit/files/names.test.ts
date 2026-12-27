import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import * as fc from 'fast-check';
import { copyWhole } from '../../../src/program/files/copy.ts';
import { place, safeName } from '../../../src/program/files/names.ts';

const never = new AbortController().signal;
function folder(t: TestContext): string {
  const made = mkdtempSync(path.join(tmpdir(), 'tabctl-names-'));
  t.after(() => rmSync(made, { recursive: true, force: true }));
  return made;
}

test('names that lead out of the folder or that a system does not take', () => {
  const expected: Record<string, string> = {
    'report.pdf': 'report.pdf',
    'Übung 日本 😀.txt': 'Übung 日本 😀.txt',
    '.hidden': '.hidden',
    '../../outside.txt': 'outside.txt',
    '..\\..\\outside.txt': 'outside.txt',
    '/etc/passwd': 'passwd',
    'C:\\Windows\\win.ini': 'win.ini',
    '..': 'file',
    '': 'file',
    ' . ': 'file',
    'a\0b\nc.txt': 'a_b_c.txt',
    'what?.txt': 'what_.txt',
    'stream.txt:hidden': 'stream.txt_hidden',
    'ends with a dot.': 'ends with a dot',
    ' spaces .txt ': 'spaces .txt',
    CON: '_CON',
    'con.txt': '_con.txt',
    'Lpt1.tar.gz': '_Lpt1.tar.gz',
    'COM¹': '_COM¹',
    'console.log': 'console.log',
    'bill\u202efdp.exe': 'billfdp.exe',
  };
  for (const [name, safe] of Object.entries(expected)) assert.equal(safeName(name), safe, JSON.stringify(name));
});

test('any name becomes one that fits everywhere', () => {
  void fc.assert(
    fc.property(fc.string({ unit: 'binary', maxLength: 400 }), (name) => {
      const safe = safeName(name);
      assert.ok(Buffer.byteLength(safe) <= 150 && safe.length > 0);
      assert.doesNotMatch(safe, /[<>:"/\\|?*\p{Cc}]|[. ]$|^\.\.?$/u);
      assert.ok(safe.isWellFormed());
      assert.equal(path.basename(safe), safe);
      assert.equal(safeName(safe), safe);
    }),
    { numRuns: 2_000 },
  );
});

test('a long name keeps its ending, and no character is cut in two', () => {
  assert.equal(path.extname(safeName(`${'long'.repeat(80)}.tar`)), '.tar');
  assert.match(safeName(`${'👩‍👩‍👧'.repeat(80)}.txt`), /^(👩‍👩‍👧)+\.txt$/u);
  assert.equal(path.extname(safeName(`a.${'x'.repeat(300)}`)).length < 300, true);
});

test('files that come together under one name are all there, whole', async (t) => {
  const from = folder(t);
  const to = path.join(from, 'to');
  mkdirSync(to);
  const names = ['a.txt', 'A.txt', '../a.txt', 'a.txt', 'sub/a.txt'];
  const all = Array.from({ length: 30 }, (_, i) => ({
    name: names[i % names.length] ?? '',
    file: path.join(from, `${i}`),
  }));
  for (const [i, { file }] of all.entries()) writeFileSync(file, `content ${i}`);
  const placed = await Promise.all(all.map(({ file, name }) => place(file, to, name, never)));
  assert.deepEqual(
    placed.map((file) => readFileSync(file, 'utf8')),
    all.map((_, i) => `content ${i}`),
  );
  assert.equal(readdirSync(to).length, 30);
});

test('a copy that is not whole is not there', async (t) => {
  const at = folder(t);
  const [from, to] = [path.join(at, 'from'), path.join(at, 'to')];
  writeFileSync(from, 'x'.repeat(30_000_000));
  await assert.rejects(copyWhole(from, to, never, 30_000_001), /the browser saved 30000001 bytes/);
  let growing = true;
  const copied = copyWhole(from, to, never).finally(() => (growing = false));
  const grows = async () => {
    for (; growing; await new Promise((next) => setImmediate(next))) appendFileSync(from, 'more');
  };
  await Promise.all([assert.rejects(copied, /changed while it was copied/), grows()]);
  const stopping = new AbortController();
  const stopped = copyWhole(from, to, stopping.signal);
  stopping.abort(Error('stopped'));
  await assert.rejects(stopped);
  writeFileSync(to, 'was here before');
  await assert.rejects(copyWhole(from, to, never), { code: 'EEXIST' });
  assert.equal(readFileSync(to, 'utf8'), 'was here before');
});
