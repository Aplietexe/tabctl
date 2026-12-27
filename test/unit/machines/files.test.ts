// Files between two machines: whole and under the right name, or an error that says so.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { renamed } from '../../../src/connector/arrive.ts';
import { fetchOne, forgetOwn, Incoming } from '../../../src/connector/files.ts';
import type { Link } from '../../../src/connector/link.ts';
import { newFolder, newMachine, serveCommand, startHarness } from './connector.ts';
import type { Orders } from './cutter.ts';
import { startStandIn } from './stand-in.ts';
import type { Options } from './stand-in.ts';

async function pair(t: TestContext, run: Options['run'], orders?: Omit<Orders, 'arrived'>) {
  const far = newMachine('pc');
  const file = path.join(far.home, 'orders.json');
  writeFileSync(file, JSON.stringify(orders ?? { cut: 'before it is sent', match: '', times: 0 }));
  const cutter = path.join(import.meta.dirname, 'cutter.ts');
  const near = newMachine('mac', { pc: [process.execPath, cutter, file, ...serveCommand(far)] });
  const program = await startStandIn({ ...far, ...(run && { run }) });
  const harness = await startHarness(near);
  t.after(async () => {
    await harness.close();
    await program.close();
  });
  const folder = newFolder('files');
  return { far, near, harness, program, folder };
}

const BIG = randomBytes(3_000_001);

test('files and folders reach the other machine whole, two with the same name too', async (t) => {
  let seen: readonly string[] = [];
  const { harness, folder } = await pair(t, ({ files }) => {
    seen = files;
    return { ok: true, parts: [{ text: 'fine' }] };
  });
  for (const name of ['a', 'b', 'photos/summer', 'photos/empty'])
    mkdirSync(path.join(folder, name), { recursive: true });
  writeFileSync(path.join(folder, 'a/report ñ.pdf'), BIG);
  writeFileSync(path.join(folder, 'b/report ñ.pdf'), 'other');
  writeFileSync(path.join(folder, 'photos/summer/1.jpg'), 'one');
  writeFileSync(path.join(folder, 'photos/none.txt'), '');
  const files = ['a/report ñ.pdf', 'b/report ñ.pdf', 'photos'].map((name) => path.join(folder, name));

  const { text } = await harness.call({ code: 'x', on: 'pc', files });
  assert.equal(text, 'fine');
  const [first = '', second = '', third = ''] = seen;
  assert.ok(readFileSync(first).equals(BIG));
  assert.equal(readFileSync(second, 'utf8'), 'other');
  assert.deepEqual(
    [first, second, third].map((file) => path.basename(file)),
    ['report ñ.pdf', 'report ñ.pdf', 'photos'],
  );
  assert.equal(readFileSync(path.join(third, 'summer/1.jpg'), 'utf8'), 'one');
  assert.equal(readFileSync(path.join(third, 'none.txt'), 'utf8'), '');
  assert.deepEqual(readdirSync(path.join(third, 'empty')), []);
});

test('files of an answer are on the agent’s machine, and the text names them there', async (t) => {
  const { far, near, harness } = await pair(t, () => {
    const files = ['x/a.csv', 'x/a.csv.zip', 'y/a.csv'].map((name) => path.join(far.home, 'files/j', name));
    for (const file of files) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `made in ${file}`);
    }
    const [one, zip, other] = files;
    const parts = [{ text: JSON.stringify({ zip, one }) }, { line: `Downloaded "${one}"` }];
    return { ok: true, parts, files: [one ?? '', zip ?? '', other ?? ''] };
  });
  const { text } = await harness.call({ code: 'x', on: 'pc' });
  assert.ok(!text.includes(far.home), text);
  const { one, zip } = JSON.parse(text.split('\n')[0] ?? '') as { one: string; zip: string };
  assert.ok(one.startsWith(path.join(near.home, 'files')));
  assert.match(readFileSync(one, 'utf8'), /x[\\/]a\.csv$/);
  assert.match(readFileSync(zip, 'utf8'), /x[\\/]a\.csv\.zip$/);
  assert.ok(text.includes(`Downloaded "${one}"`));
  // The third was named nowhere, and has the same name as the first.
  const third = /File: "(.*)"$/.exec(text)?.[1] ?? '';
  assert.equal(path.basename(third), 'a (2).csv');
  assert.match(readFileSync(third, 'utf8'), /y[\\/]a\.csv$/);
});

test('a name that looks like that of an unfinished file is a name like any other, both ways', async (t) => {
  const names = ['data.csv.part', 'data.csv', 'b.csv', 'b.csv.part', `${'n'.repeat(250)}.csv`];
  let seen: readonly string[] = [];
  const { far, near, harness, folder } = await pair(t, ({ files }) => {
    seen = files;
    const made = names.map((name) => path.join(far.home, 'files/j', name));
    mkdirSync(path.join(far.home, 'files/j'), { recursive: true });
    for (const file of made) writeFileSync(file, path.basename(file));
    return { ok: true, parts: [], files: made };
  });
  mkdirSync(path.join(folder, 'all'));
  for (const name of names) writeFileSync(path.join(folder, 'all', name), name);
  const { text, isError } = await harness.call({ code: 'x', on: 'pc', files: [path.join(folder, 'all')] });
  assert.equal(isError, false, text);

  const [there = ''] = seen;
  const here = [...text.matchAll(/File: "(.*)"$/gm)].map(([, file = '']) => file);
  assert.deepEqual(
    here.map((file) => [path.dirname(path.dirname(file)), readFileSync(file, 'utf8')]),
    names.map((name) => [path.join(near.home, 'files'), name]),
  );
  for (const arrived of [there, path.dirname(here[0] ?? '')]) {
    assert.deepEqual(readdirSync(arrived).toSorted(), names.toSorted());
    for (const name of names) assert.equal(readFileSync(path.join(arrived, name), 'utf8'), name);
  }
});

test('a connection cut while a folder is sent: the script gets the folder with nothing else in it', async (t) => {
  let seen: readonly string[] = [];
  const run: Options['run'] = ({ files }) => {
    seen = files;
    return { ok: true, parts: [] };
  };
  const { harness, folder } = await pair(t, run, { cut: 'before the answer', match: '"do":"chunk"', times: 1 });
  mkdirSync(path.join(folder, 'all'));
  writeFileSync(path.join(folder, 'all/big.bin'), BIG);
  const { text, isError } = await harness.call({ code: 'x', on: 'pc', files: [path.join(folder, 'all')] });
  assert.equal(isError, false, text);
  const [there = ''] = seen;
  assert.equal(path.basename(there), 'all');
  assert.deepEqual(readdirSync(there), ['big.bin']);
  assert.ok(readFileSync(path.join(there, 'big.bin')).equals(BIG));
});

for (const [way, match] of [
  ['to', '"do":"chunk"'],
  ['from', '"do":"read"'],
] as const)
  test(`a connection cut in the middle of a file ${way} the other machine: it arrives whole all the same`, async (t) => {
    const { far, harness, program, folder } = await pair(
      t,
      ({ files }) => {
        const [given = ''] = files;
        const made = path.join(far.home, 'made.bin');
        writeFileSync(made, readFileSync(given));
        return { ok: true, parts: [], files: [made] };
      },
      { cut: 'in the middle of the answer', match, times: 1 },
    );
    const file = path.join(folder, 'big.bin');
    writeFileSync(file, BIG);
    const { text, isError } = await harness.call({ code: 'x', on: 'pc', files: [file] });
    assert.equal(isError, false, text);
    assert.ok(readFileSync(/File: "(.*)"$/.exec(text)?.[1] ?? '').equals(BIG));
    assert.equal(program.ran().length, 1);
  });

test('a file that cannot be fetched is an error with the way to try again, and no half file stays', async (t) => {
  const { far, near, harness } = await pair(
    t,
    () => {
      writeFileSync(path.join(far.home, 'big.bin'), BIG);
      return { ok: true, parts: [{ text: 'saved' }], files: [path.join(far.home, 'big.bin')] };
    },
    { cut: 'before the answer', match: '"do":"read"', times: 2 },
  );
  const first = await harness.call({ code: 'x', on: 'pc' });
  assert.equal(first.isError, true);
  assert.match(first.text, /^saved\n.*still on the other machine, because copying it failed: "the network is down"/);
  const job = /`job`: "(\S+)"/.exec(first.text)?.[1] ?? '';
  const folders = readdirSync(path.join(near.home, 'files'));
  assert.deepEqual(
    folders.flatMap((name) => readdirSync(path.join(near.home, 'files', name))),
    [],
  );

  const { text } = await harness.call({ job });
  assert.ok(readFileSync(/File: "(.*)"$/.exec(text)?.[1] ?? '').equals(BIG));
});

test('a file that is not there: the script does not run', async (t) => {
  const { harness, program } = await pair(t, undefined);
  const { text, isError } = await harness.call({ code: 'x', on: 'pc', files: [path.resolve('/no/such/file')] });
  assert.equal(isError, true);
  assert.ok(text.includes(`did not run. There is no file "${path.resolve('/no/such/file')}"`), text);
  assert.equal(program.ran().length, 0);
});

test('a big file does not hold up other calls', async (t) => {
  const { harness, folder, program } = await pair(t, ({ code }) => ({ ok: true, parts: [{ text: code }] }));
  const file = path.join(folder, 'big.bin');
  writeFileSync(file, randomBytes(60_000_000));
  const big = harness.call({ code: 'big', on: 'pc', files: [file] });
  await harness.call({ code: 'small', on: 'pc' });
  const [first] = program.asked.flatMap((ask) => (ask.ask === 'run' ? [ask.code] : []));
  assert.equal(first, 'small');
  assert.equal((await big).text, 'big');
});

test('what arrives damaged does not count, and nothing is written outside the folder for files', async () => {
  const { home } = newMachine('pc');
  process.env['TABCTL_HOME'] = home;
  const incoming = new Incoming();
  for (const name of ['../x', 'j/../../x', 'j//x', 'j/./x', '/etc/x', 'j'])
    await assert.rejects(incoming.take({ do: 'begin', name }), /not a name/, name);
  await assert.rejects(incoming.take({ do: 'chunk', path: '/etc/x', at: 0, base64: 'eA==' }), /not begun/);

  const { path: file = '' } = await incoming.take({ do: 'begin', name: 'j/0/x' });
  await incoming.take({ do: 'chunk', path: file, at: 0, base64: 'eA==' });
  await assert.rejects(incoming.take({ do: 'end', path: file, size: 1, sha256: 'not this' }), /did not arrive whole/);
  assert.deepEqual(readdirSync(path.dirname(file)), []);
});

test('two files that have the same name on this machine: the second does not replace the first', async () => {
  const { home } = newMachine('pc');
  process.env['TABCTL_HOME'] = home;
  const incoming = new Incoming();
  const paths: string[] = [];
  // As README and readme are, where the letters of a name count as the same.
  for (const text of ['1', '2']) {
    const { path: file = '' } = await incoming.take({ do: 'begin', name: 'j/0/docs/readme.md' });
    await incoming.take({ do: 'chunk', path: file, at: 0, base64: Buffer.from(text).toString('base64') });
    const sha256 = createHash('sha256').update(text).digest('hex');
    paths.push((await incoming.take({ do: 'end', path: file, size: 1, sha256 })).path ?? '');
  }
  assert.deepEqual(
    paths.map((file) => path.basename(file)),
    ['readme.md', 'readme (2).md'],
  );
  assert.deepEqual(
    paths.map((file) => readFileSync(file, 'utf8')),
    ['1', '2'],
  );
});

test('a name from another machine does not lead out of the folder', async () => {
  const home = process.env['TABCTL_HOME'];
  process.env['TABCTL_HOME'] = newFolder('home');
  try {
    const none = createHash('sha256').digest('hex');
    const link = { file: async () => ({ size: 0, sha256: none }) } as unknown as Link;
    const folder = path.join(newFolder('files'), 'job');
    for (const name of ['..', '.', ''])
      assert.equal(path.dirname(await fetchOne(() => link, `/tmp/${name}`, folder)), folder);
  } finally {
    process.env['TABCTL_HOME'] = home;
  }
});

test('what tabctl made for itself is kept for a day, and what scripts brought is not touched', async () => {
  const { home } = newMachine('pc');
  process.env['TABCTL_HOME'] = home;
  const old = new Date(Date.now() - 25 * 3600_000);
  for (const file of ['old/given/0/a', 'both/given/0/a', 'both/b', 'new/given/0/a']) {
    mkdirSync(path.join(home, 'files', path.dirname(file)), { recursive: true });
    writeFileSync(path.join(home, 'files', file), '');
  }
  // One that a script brought can be called so too, and what was left of a copy has a name that only we give.
  const left = `.${randomUUID()}.tabctl.part`;
  const brought = ['named/given', 'named/a.part', 'named/report.tabctl.part'];
  for (const file of [...brought, `named/${left}`, `broken/${left}`]) {
    mkdirSync(path.join(home, 'files', path.dirname(file)), { recursive: true });
    writeFileSync(path.join(home, 'files', file), '');
    utimesSync(path.join(home, 'files', file), old, old);
  }
  for (const job of ['old', 'both']) utimesSync(path.join(home, 'files', job, 'given'), old, old);
  for (const job of ['old', 'new']) mkdirSync(path.join(home, 'answers', job), { recursive: true });
  writeFileSync(path.join(home, 'answers/old/answer.txt'), '');
  utimesSync(path.join(home, 'answers/old'), old, old);
  await forgetOwn();
  assert.deepEqual(readdirSync(path.join(home, 'answers')), ['new']);
  assert.deepEqual(readdirSync(path.join(home, 'files')).toSorted(), ['both', 'named', 'new']);
  assert.deepEqual(readdirSync(path.join(home, 'files/named')).toSorted(), ['a.part', 'given', 'report.tabctl.part']);
  assert.deepEqual(readdirSync(path.join(home, 'files/both')), ['b']);
});

test('paths of Windows are found as they are, inside JSON and with /', () => {
  const from = 'C:\\Users\\me\\a.csv';
  const here = new Map([
    [from, '/home/me/a.csv'],
    [`${from}.zip`, '/home/me/b.zip'],
  ]);
  const change = (text: string) => renamed({ text }, here);
  assert.deepEqual(change(`it is ${from}.zip, ${from}`), { text: 'it is /home/me/b.zip, /home/me/a.csv' });
  assert.deepEqual(change(JSON.stringify({ from })), { text: '{"from":"/home/me/a.csv"}' });
  assert.deepEqual(change('C:/Users/me/a.csv'), { text: '/home/me/a.csv' });
  // And towards an agent on Windows.
  const there = new Map([['/home/me/a.csv', from]]);
  assert.deepEqual(renamed({ line: '"/home/me/a.csv"' }, there), { line: `"${from}"` });
});
