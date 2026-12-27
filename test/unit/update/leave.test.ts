// How a program promises to end, and what is left of that when it cannot.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { start } from '../../../src/core/jobs-saved.ts';
import { parsers } from '../../../src/program/kept.ts';
import { Disk } from '../../../src/program/shell/disk.ts';
import { JobShell } from '../../../src/program/shell/jobs.ts';
import { Queue } from '../../../src/program/shell/queue.ts';
import { Leave } from '../../../src/program/update/leave.ts';
import type { ProfileId } from '../../../src/shared/names.ts';

const home = mkdtempSync(path.join(tmpdir(), 'tabctl-leave-'));
process.env['TABCTL_HOME'] = home;
after(() => rmSync(home, { recursive: true, force: true }));

/** Its handover does what `promises` does. */
function program(promises: () => Promise<void>) {
  const ended = Promise.withResolvers<void>();
  const failed = (error: unknown): never => assert.fail(String(error));
  const queue = new Queue(failed);
  const disk = new Disk('p1' as ProfileId, assert.fail);
  const jobs: JobShell = new JobShell(
    {
      queue,
      disk,
      version: '1.0.0',
      tabsOf: () => [],
      run: () => {},
      stop: () => {},
      forget: () => {},
      promised: (how) => leave.promised(how),
      end: () => leave.end('key'),
    },
    start([], parsers, Date.now()),
  );
  const nothing = async () => {};
  let stayed = 0;
  const leave: Leave = new Leave({
    handover: { promises, staysAfterAll: async () => void (stayed += 1), leaves: nothing, browserEnded: nothing },
    isLeaving: () => jobs.state.hold.is === 'leaving',
    replaced: () => jobs.send({ on: 'replaced' }),
    saved: () => disk.done(),
    reloadExtension: nothing,
    end: ended.resolve,
    failed,
  });
  return { jobs, ended: ended.promise, stayed: () => stayed };
}

test('it cannot write down what goes along: it says why and stays, and the next update takes it', async () => {
  const errors = [new Error('no space left')];
  const { jobs, ended, stayed } = program(async () => {
    const error = errors.pop();
    if (error) throw error;
  });
  const order = { ask: 'switch', to: '1.1.0', reloadExtension: false } as const;
  assert.equal((await jobs.handle({ ask: 'hold', forMs: 1000, update: 'one' })).ok, true);
  assert.deepEqual(await jobs.handle({ ...order, update: 'one' }), {
    ok: false,
    parts: [{ text: 'no space left' }],
    version: '1.0.0',
  });
  assert.equal(jobs.state.hold.is, 'off');
  assert.equal(stayed(), 1);

  assert.equal((await jobs.handle({ ask: 'hold', forMs: 1000, update: 'two' })).ok, true);
  assert.equal((await jobs.handle({ ...order, update: 'two' })).ok, true);
  writeFileSync(path.join(home, 'current'), '1.1.0\n');
  await ended;
});

test('one update is called off and the next follows at once: it ends for that one', { timeout: 5000 }, async () => {
  const { jobs, ended } = program(async () => {});
  for (const [update, to] of [
    ['one', '1.2.0'],
    ['two', '1.3.0'],
  ] as const) {
    assert.equal((await jobs.handle({ ask: 'hold', forMs: 1000, update })).ok, true);
    assert.equal((await jobs.handle({ ask: 'switch', to, reloadExtension: false, update })).ok, true);
    if (update === 'one') await jobs.handle({ ask: 'release', update });
  }
  writeFileSync(path.join(home, 'current'), '1.3.0\n');
  await ended;
});

test('an update of the first version gives itself no number, and still gets all it asks for', async () => {
  const { jobs } = program(async () => {});
  assert.equal((await jobs.handle({ ask: 'hold', forMs: 1000 })).ok, true);
  assert.equal((await jobs.handle({ ask: 'sure' })).ok, true);
  await jobs.handle({ ask: 'release' });
  assert.equal(jobs.state.hold.is, 'off');
});
