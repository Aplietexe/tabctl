// What takes too long. The connector runs inside the test here, so that a call can begin "49 seconds ago".
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { linkTo } from '../../../src/connector/link.ts';
import type { Answer, FileStep } from '../../../src/shared/wire.ts';
import { afterMark, newMachine, serveCommand } from './connector.ts';
import { startStandIn } from './stand-in.ts';
import type { Options } from './stand-in.ts';

const machine = newMachine('mac');
process.env['TABCTL_HOME'] = machine.home;
const connector = await import('../../../src/connector/ask.ts');
after(() => connector.close());

const JOB = 'abc234';
let calls = 0;

const before = (seconds: number) => Date.now() - seconds * 1000;

async function call(
  input: object,
  secondsAgo = 0,
  more: object = {},
): Promise<{ text: string; isError: boolean; again: false | object }> {
  calls += 1;
  const again = { job: JOB, began: before(secondsAgo), ...more };
  const result = await connector.call(input, { call: String(calls), again });
  if ('again' in result) return { text: '', isError: false, again: result.again };
  const text = result.content.map((one) => ('text' in one ? one.text : '')).join('\n');
  return { text: afterMark(text), isError: result.isError, again: false };
}

async function program(t: TestContext, options: Omit<Options, 'home'>) {
  const running = await startStandIn({ ...machine, ...options });
  t.after(() => running.close());
  return running;
}

test(
  'a script longer than a call may take: the job is named in time, and later it is collected',
  { timeout: 20_000 },
  async (t) => {
    const ended = Promise.withResolvers<Answer>();
    t.after(() => ended.resolve({ ok: false, parts: [] }));
    const { ran } = await program(t, { run: () => ended.promise });
    const first = await call({ code: 'x' }, 49.8);
    assert.equal(first.isError, false);
    assert.match(first.text, /no answer from mac yet.*call again with `job`: "mac\/job-abc234/);
    const second = await call({ job: `mac/job-${JOB}` }, 49.9);
    assert.match(second.text, /no answer from mac yet/);
    ended.resolve({ ok: true, parts: [{ text: 'all of it' }] });
    assert.equal((await call({ job: `mac/job-${JOB}` })).text, 'all of it');
    assert.deepEqual(ran(), [JOB]);
  },
);

test('the collection deadline includes waiting for the program to answer', { timeout: 20_000 }, async (t) => {
  const reply = Promise.withResolvers<void>();
  t.after(() => reply.resolve());
  const here = await program(t, { collected: () => ({ ok: true, parts: [{ text: 'ready' }] }) });
  here.onAsk(() => reply.promise);
  const job = `job-${JOB}@2`;
  const waiting = await call({ job }, 49.8);
  assert.match(waiting.text, /no answer from mac yet.*"job-abc234@2"/);
  const rest = call({ job });
  reply.resolve();
  assert.equal((await rest).text, 'ready');
});

test('a slow collection keeps its cursor, and readers share only the file', { timeout: 20_000 }, async (t) => {
  const far = newMachine('pc');
  const near = newMachine('here', { pc: serveCommand(far) });
  process.env['TABCTL_HOME'] = near.home;
  t.after(() => {
    process.env['TABCTL_HOME'] = machine.home;
  });
  const from = path.join(far.home, 'receipt.txt');
  writeFileSync(from, 'original');
  const there = await startStandIn({
    ...far,
    collected: ({ had, job }) => ({
      ok: true,
      parts: [{ text: `after ${had}: ${from}` }],
      files: [from],
      ...(had && { running: { job, had: had + 1 } }),
    }),
  });
  t.after(() => there.close());
  const link = linkTo('pc', serveCommand(far));
  await link.browsers();
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  const file = link.file.bind(link);
  let reads = 0;
  t.mock.method(link, 'file', async (step: FileStep) => {
    if (step.do === 'read') {
      reads += 1;
      await release.promise;
    }
    return file(step);
  });

  const job = `pc/job-${JOB}@3`;
  const first = await call({ job }, 49.5);
  assert.equal(first.isError, false);
  assert.match(first.text, /files are still on their way.*pc\/job-abc234@3/);
  assert.doesNotMatch(first.text, /script is done/);
  const again = call({ job });
  const all = call({ job: `pc/chrome/job-${JOB}` }, 49.5);
  assert.match((await all).text, /files are still on their way/);
  assert.equal(reads, 1);
  release.resolve();

  const folder = path.join(near.home, 'files', JOB);
  const here = path.join(folder, 'receipt.txt');
  assert.equal((await again).text, `after 3: ${here}`);
  assert.equal((await call({ job: `pc/chrome/job-${JOB}` })).text, `after 0: ${here}`);
  assert.equal(reads, 1);
  assert.deepEqual(readdirSync(folder), ['receipt.txt']);
  writeFileSync(here, 'modified');
  const next = path.join(folder, 'receipt (2).txt');
  assert.equal((await call({ job })).text, `after 3: ${next}`);
  assert.equal(readFileSync(here, 'utf8'), 'modified');
  assert.equal(readFileSync(next, 'utf8'), 'original');
  assert.equal((await call({ job })).text, `after 3: ${next}`);
  assert.equal(reads, 2);
  renameSync(next, path.join(folder, 'moved.txt'));
  assert.equal((await call({ job })).text, `after 3: ${next}`);
  assert.equal(readFileSync(next, 'utf8'), 'original');
  assert.equal(reads, 3);
});

test('a machine that stayed at another version: tried again for ten seconds, then said, and nothing ran', async (t) => {
  const { asked } = await program(t, { version: '1.0.0' });
  // However long it has waited for the update before, the ten seconds begin when the versions differ.
  const { again } = await call({ code: 'x' }, 30);
  assert.ok(again && 'differs' in again && Number(again.differs) > before(5));
  assert.ok((await call({ code: 'x' }, 30, { differs: before(9) })).again);
  const { text, isError } = await call({ code: 'x' }, 30, { differs: before(11) });
  assert.equal(isError, true);
  assert.match(
    text,
    /did not run\. mac has version "1\.0\.0" of tabctl and this machine has "0\.0\.0".*[\\/]bin[\\/]tabctl(\.cmd)?'? update/,
  );
  assert.deepEqual(asked, []);
});

test('a browser that never gets ready: tried again for 45 seconds, then said', async (t) => {
  await program(t, { once: false, run: () => ({ ok: false, parts: [], again: 'starting' }) });
  assert.ok((await call({ code: 'x' }, 44)).again);
  const { text, isError } = await call({ code: 'x' }, 46);
  assert.equal(isError, true);
  assert.match(text, /did not run, because the browser on mac has not finished starting/);
});
