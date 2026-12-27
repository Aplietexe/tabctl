// A connection that breaks never runs a script twice, never loses it, and never leaves the agent guessing.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { newMachine, noWay, serveCommand, startHarness } from './connector.ts';
import type { Orders, Where } from './cutter.ts';
import { startStandIn } from './stand-in.ts';
import type { Options } from './stand-in.ts';

async function twoMachines(t: TestContext, orders: Omit<Orders, 'arrived'>, run?: Options['run']) {
  const far = newMachine('pc');
  const file = path.join(far.home, 'orders.json');
  writeFileSync(file, JSON.stringify({ ...orders, arrived: path.join(far.home, 'ran-p1.json') }));
  const cutter = path.join(import.meta.dirname, 'cutter.ts');
  const near = newMachine('mac', { pc: [process.execPath, cutter, file, ...serveCommand(far)] });
  const program = await startStandIn({ ...far, ...(run && { run }) });
  const harness = await startHarness(near);
  t.after(async () => {
    await harness.close();
    await program.close();
  });
  const sent = () => program.asked.filter(({ ask }) => ask === 'run').length;
  const repair = () => writeFileSync(file, JSON.stringify({ ...orders, times: 0, stays: false }));
  return { harness, program, sent, repair };
}

const RUN = '"ask":"run"';
const EVERYWHERE: readonly Where[] = [
  'before it is sent',
  'after it was sent',
  'before the answer',
  'in the middle of the answer',
];

describe('a connection cut once', { concurrency: true }, () => {
  for (const cut of EVERYWHERE)
    test(cut, async (t) => {
      // While it is cut, the script still runs. It ends when somebody asks for it.
      const asked = Promise.withResolvers<void>();
      const { harness, program, sent } = await twoMachines(t, { cut, match: RUN, times: 1 }, async ({ code }) => {
        if (cut === 'after it was sent') await asked.promise;
        return { ok: true, parts: [{ text: `ran ${code}` }] };
      });
      program.onAsk(({ ask }) => ask === 'collect' && asked.resolve());
      const { text, isError } = await harness.call({ code: 'return 1', on: 'pc' });
      assert.equal(text, 'ran return 1');
      assert.equal(isError, false);
      assert.equal(program.ran().length, 1);
      // Not only saved by the program, which knows the number: it was asked for, and not sent again.
      assert.equal(sent(), 1);
    });
});

const NOT_KNOWN = { 'breaks again': { times: 2 }, 'cannot be made again': { times: 1, stays: true } };
for (const [what, how] of Object.entries(NOT_KNOWN))
  test(`a connection that ${what}: the agent gets the name of the job, and later its answer`, async (t) => {
    const { harness, program, repair } = await twoMachines(t, { cut: 'before the answer', match: '"ask":', ...how });
    const first = await harness.call({ code: 'return 1', on: 'pc' });
    assert.equal(first.isError, true);
    assert.match(first.text, /connection to pc broke: "the network is down"/);
    assert.doesNotMatch(first.text, /did not run/);
    const job = /`job`: "(pc\/job-\w+)"/.exec(first.text)?.[1];
    assert.ok(job, first.text);
    assert.equal(program.ran().length, 1);

    repair();
    const later = await harness.call({ job });
    assert.equal(later.text, 'ran return 1');
    assert.equal(program.ran().length, 1);
  });

test('a machine that is off: the script certainly did not run, and the others are named', async (t) => {
  const near = newMachine('mac', { pc: noWay('Connection timed out') });
  const program = await startStandIn(near);
  const harness = await startHarness(near);
  t.after(async () => {
    await harness.close();
    await program.close();
  });
  const { text, isError } = await harness.call({ code: 'return 1', on: 'pc/chrome' });
  assert.equal(isError, true);
  assert.match(text, /did not run\. pc could not be reached, so it may be off: "Connection timed out"/);
  assert.match(text, /can be used now: mac\/chrome\.$/);
  assert.equal(program.ran().length, 0);
});
