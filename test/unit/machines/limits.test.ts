// What takes too long. The connector runs inside the test here, so that a call can begin "49 seconds ago".
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import type { Answer } from '../../../src/shared/wire.ts';
import { afterMark, newMachine } from './connector.ts';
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
