import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asScript, whose } from '../../../src/program/scripts/whose.ts';
import type { Script } from '../../../src/program/scripts/script.ts';
import { Alarm, Core, Queue } from '../../../src/program/shell/queue.ts';

const nobody = (error: unknown): void => assert.fail(String(error));

void test('the core sees one event after another, also those that its own orders cause', () => {
  const seen: string[] = [];
  let inside = false;
  const core: Core<number, string, string> = new Core(
    new Queue(nobody),
    0,
    (state, event) => {
      assert.equal(inside, false, 'two at once');
      inside = true;
      seen.push(`${event} at ${state}`);
      inside = false;
      return [state + 1, event === 'first' ? ['second', 'third'] : []];
    },
    (order) => core.send(order),
  );
  core.send('first');
  assert.deepEqual(seen, ['first at 0', 'second at 1', 'third at 2']);
  assert.equal(core.state, 3);
});

void test('an error in one turn is told, and the next one comes all the same', () => {
  const [errors, seen]: [unknown[], string[]] = [[], []];
  const queue = new Queue((error) => errors.push(error));
  queue.add(() => {
    queue.add(() => seen.push('next'));
    throw new Error('of this turn');
  });
  assert.deepEqual([errors.map(String), seen], [['Error: of this turn'], ['next']]);
});

void test('nothing in the queue belongs to the script that caused it', () => {
  const queue = new Queue(nobody);
  const found: unknown[] = [];
  const script = {} as Script;
  asScript(script, () => {
    queue.add(() => found.push(whose()));
    found.push(whose());
  });
  assert.deepEqual(found, [undefined, script]);
});

void test('an alarm rings once, at the last time that was set, and at once for a time that is over', async () => {
  const rang: number[] = [];
  const start = Date.now();
  await new Promise<void>((done) => {
    const alarm = new Alarm(() => {
      rang.push(Date.now() - start);
      if (rang.length === 2) return done();
      alarm.set(start - 60_000);
    });
    alarm.set(start + 5);
    alarm.set(start + 60);
  });
  assert.equal(rang.length, 2);
  assert.ok((rang[0] ?? 0) >= 60, `too early: ${rang[0]}`);
});
