// What the SPEC says about jobs and about an update in one program, one sentence at a time, with exact times.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { UpdateId } from '../../../src/core/jobs-hold.ts';
import { start, write, type JobFile } from '../../../src/core/jobs-saved.ts';
import { recent, step, type CallId, type JobEvent, type JobOrder, type ReaderId } from '../../../src/core/jobs.ts';
import type { JobId } from '../../../src/core/names.ts';

const SECOND = 1000;
const DAY = 24 * 3600 * SECOND;
const a = 'a' as JobId;
const b = 'b' as JobId;
const me = 'me' as UpdateId;
const text = (x: unknown) => (typeof x === 'string' ? x : undefined);

/** With a disk that always works. */
class Core {
  state;
  disk = new Map<JobId, string>();
  constructor(files: readonly JobFile[] = [], now = 0) {
    [this.state] = start<string, string>(files, { note: text, answer: text }, now);
  }
  at(now: number, ...events: JobEvent<string, string>[]): JobOrder<string, string>[] {
    return events.flatMap((event) => {
      const [state, orders] = step(this.state, event, now);
      this.state = state;
      const saves = orders.flatMap((order) => (order.do === 'save' ? [order.job] : []));
      for (const job of saves) this.disk.set(job, write(state, job));
      const later = saves.flatMap((job) => this.at(now, { on: 'saved', job }));
      return [...orders.filter((order) => order.do !== 'save' && order.do !== 'wake'), ...later];
    });
  }
  sends = (now: number, job: JobId, reader: number) =>
    this.at(now, { on: 'submitted', job, call: 'call' as CallId, reader: reader as ReaderId, waitMs: 50 * SECOND });
  collects = (now: number, job: JobId, reader: number, had: number) =>
    this.at(now, { on: 'collect', job, reader: reader as ReaderId, had, waitMs: 0 });
  ends = (now: number, job: JobId, answer = 'done') =>
    this.at(now, { on: 'ended', job, how: 'finished' }, { on: 'answered', job, answer });
  updates = (now: number, on: 'sure' | 'release' | 'switch' | 'hold', reader: number, by = me) =>
    this.at(
      now,
      on === 'hold'
        ? { on, by, reader: reader as ReaderId, forMs: 20 * SECOND }
        : { on, by, reader: reader as ReaderId },
    );
}
const run = (job: JobId) => ({ do: 'run', job });
const ready = (to: number, leftMs?: number) => ({
  do: 'reply',
  to,
  what: { is: 'ready', ...(leftMs !== undefined && { leftMs }) },
});
/** Of all replies: to whom, how the job is, its notes, and its answer. */
const told = (orders: JobOrder<string, string>[]) =>
  orders.flatMap((order) =>
    order.do === 'reply' && order.what.is === 'job'
      ? [[order.to, order.what.now, order.what.notes.join(' '), order.what.answer]]
      : [],
  );

void describe('a job', () => {
  void test('goes on after 50 s, when its agent gets what there is so far', () => {
    const core = new Core();
    assert.deepEqual(core.sends(0, a, 1), [run(a)]);
    core.at(SECOND, { on: 'note', job: a, note: 'one' });
    assert.deepEqual(core.at(50 * SECOND - 1, { on: 'time' }), []);
    assert.deepEqual(told(core.at(50 * SECOND, { on: 'time' })), [[1, 'running', 'one', undefined]]);
    core.at(60 * SECOND, { on: 'note', job: a, note: 'two' });
    core.ends(3 * DAY, a);
    assert.deepEqual(told(core.collects(3 * DAY, a, 2, 1)), [[2, 'finished', 'two', 'done']]);
  });

  void test('that is sent twice runs once, and both get the answer', () => {
    const core = new Core();
    core.sends(0, a, 1);
    assert.deepEqual(core.sends(1, a, 2), []);
    assert.deepEqual(told(core.ends(2, a)), [
      [1, 'finished', '', 'done'],
      [2, 'finished', '', 'done'],
    ]);
    assert.deepEqual(told(core.sends(3, a, 3)), [[3, 'finished', '', 'done']]);
  });

  void test('gives each agent every note that this one has not seen', () => {
    const core = new Core();
    core.sends(0, a, 1);
    for (const note of ['one', 'two', 'three']) core.at(1, { on: 'note', job: a, note });
    assert.deepEqual(told(core.collects(2, a, 2, 2)), [[2, 'running', 'three', undefined]]);
    assert.deepEqual(told(core.collects(2, a, 3, 0)), [[3, 'running', 'one two three', undefined]]);
  });

  void test('is kept for a day after its end', () => {
    const core = new Core();
    core.sends(0, a, 1);
    core.ends(SECOND, a);
    assert.equal(told(core.collects(DAY, a, 2, 0)).length, 1);
    assert.deepEqual(core.at(DAY + SECOND, { on: 'time' }), [{ do: 'forget', job: a }]);
    const what = { is: 'unknown job', job: a };
    assert.deepEqual(core.collects(DAY + SECOND, a, 3, 0), [{ do: 'reply', to: 3, what }]);
  });

  void test('that is stopped says how far it got, for 10 s at most, and nothing after that counts', () => {
    const core = new Core();
    core.sends(0, a, 1);
    core.at(1, { on: 'note', job: a, note: 'one' });
    assert.deepEqual(core.at(2, { on: 'stop', job: a, reader: 2 as ReaderId }), [{ do: 'stop', job: a }]);
    core.at(3, { on: 'note', job: a, note: 'two' });
    assert.deepEqual(told(core.at(10 * SECOND + 2, { on: 'time' })), [
      [1, 'stopped', 'one', undefined],
      [2, 'stopped', 'one', undefined],
    ]);
    assert.deepEqual(core.ends(11 * SECOND, a), []);
  });

  void test('that ran when the browser closed has ended, with its notes, and does not run again', () => {
    const before = new Core();
    before.sends(0, a, 1);
    before.at(1, { on: 'note', job: a, note: 'one' });
    const core = new Core([{ job: a, text: before.disk.get(a) }], 5);
    assert.deepEqual(
      recent(core.state, 20).map(({ job, now }) => [job, now]),
      [[a, 'restart']],
    );
    assert.deepEqual(told(core.sends(6, a, 1)), []);
    assert.deepEqual(told(core.at(6, { on: 'saved', job: a })), [[1, 'restart', 'one', undefined]]);
  });

  void test('whose file is damaged does not run again either', () => {
    for (const damaged of ['', '{"since":1,"sta', 'null', '[]', 7, undefined]) {
      const core = new Core([{ job: a, text: damaged }]);
      core.at(1, { on: 'saved', job: a });
      assert.deepEqual(told(core.sends(2, a, 1)), [[1, 'restart', '', undefined]]);
    }
  });
});

void describe('an update in one program', () => {
  void test('new scripts wait while the running ones finish, and then run in the new version', () => {
    const core = new Core();
    core.sends(0, a, 1);
    assert.deepEqual(core.updates(SECOND, 'hold', 2), []);
    assert.deepEqual(core.sends(2 * SECOND, b, 3), []);
    assert.deepEqual(core.ends(3 * SECOND, a).slice(-1), [ready(2)]);
    assert.deepEqual(core.updates(4 * SECOND, 'sure', 4), [ready(4)]);
    const again = { do: 'reply', to: 3, what: { is: 'updating', job: b } };
    assert.deepEqual(core.updates(5 * SECOND, 'switch', 5), [ready(5, 26 * SECOND)]);
    assert.deepEqual(core.at(6 * SECOND, { on: 'replaced' }), [again, { do: 'end' }]);

    const next = new Core(
      [...core.disk].map(([job, all]) => ({ job, text: all })),
      6 * SECOND,
    );
    next.at(6 * SECOND, { on: 'saved', job: b });
    assert.deepEqual(next.sends(6 * SECOND, b, 1), [run(b)]);
  });

  void test('is refused if a script still runs, which is named, and what waited runs', () => {
    const core = new Core();
    core.sends(0, a, 1);
    core.updates(SECOND, 'hold', 2);
    core.sends(2 * SECOND, b, 3);
    const what = { is: 'not ready', why: { is: 'busy', jobs: [a] } };
    assert.deepEqual(core.at(21 * SECOND, { on: 'time' }), [{ do: 'reply', to: 2, what }, run(b)]);
  });

  void test('scripts wait for half a minute at most, and then it is too late to switch', () => {
    const core = new Core();
    core.updates(0, 'hold', 1);
    core.sends(SECOND, a, 2);
    assert.deepEqual(core.at(30 * SECOND - 1, { on: 'time' }), []);
    assert.deepEqual(core.at(30 * SECOND, { on: 'time' }), [run(a)]);
    const what = { is: 'not ready', why: { is: 'too late' } };
    assert.deepEqual(core.updates(30 * SECOND, 'switch', 3), [{ do: 'reply', to: 3, what }]);
  });

  void test('that is called off after the promise to end: this version goes on, and runs what waited', () => {
    for (const how of ['nobody came', 'released'] as const) {
      const core = new Core();
      core.updates(0, 'hold', 1);
      core.updates(SECOND, 'switch', 2);
      core.sends(2 * SECOND, a, 3);
      if (how === 'released') assert.deepEqual(core.updates(3 * SECOND, 'release', 4), [ready(4), run(a)]);
      else assert.deepEqual(core.at(30 * SECOND, { on: 'time' }), [run(a)]);
      assert.deepEqual(core.at(31 * SECOND, { on: 'replaced' }), []);
    }
  });

  void test('is not disturbed by a second one', () => {
    const core = new Core();
    core.updates(0, 'hold', 1);
    const other = 'other' as UpdateId;
    const what = { is: 'not ready', why: { is: 'other update' } };
    assert.deepEqual(core.updates(1, 'hold', 2, other), [{ do: 'reply', to: 2, what }]);
    core.updates(2, 'release', 3, other);
    assert.deepEqual(core.updates(3, 'sure', 4), [ready(4)]);
  });
});
