// What the updating command makes of each answer. The decisions have their own tests in test/unit/core.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { rollOut } from '../../../src/command/rollout.ts';
import type { Take } from '../../../src/command/rollout.ts';
import { write } from '../../../src/shared/answer.ts';
import { sayAll } from '../../../src/shared/facts.ts';
import { NotReached } from '../../../src/shared/reach.ts';
import type { Stepped, UpdateStep } from '../../../src/shared/wire.ts';

const OLD = { ok: true, why: '', version: '1.0.0' };
const NEW = { ok: true, why: '', version: '1.1.0' };
type Does = Partial<Record<UpdateStep['do'], Stepped | Error | 'nothing'>>;

/** An update of mac and pc. `pc` does everything it is told, except for what is given. */
async function update(does: Does, t?: TestContext): Promise<{ text: string; sent: readonly string[] }> {
  t?.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const sent: string[] = [];
  const take: Take = async (machine, step) => {
    sent.push(`${machine} ${step.do}`);
    const got = (machine === 'pc' && does[step.do]) || (step.do === 'switch' ? NEW : OLD);
    if (got === 'nothing') return new Promise(() => {});
    if (got instanceof Error) throw got;
    return got;
  };
  let over = false;
  const all = rollOut(['mac', 'pc'], { version: '1.1.0', sha256: 'x' }, take).finally(() => (over = true));
  while (!over) {
    await nextTurn();
    t?.mock.timers.runAll();
  }
  const said = write(sayAll(await all), (words) => words).map((part) => ('line' in part ? part.line : part.text));
  return { text: said.join('\n'), sent };
}
const MAC = 'mac has version "1.1.0" now.';

test('each machine is told what the others need it to do, and the end says how each stands', async () => {
  const { text, sent } = await update({});
  assert.equal(text, `${MAC}\npc has version "1.1.0" now.`);
  const steps = ['receive', 'hold', 'sure', 'switch'];
  assert.deepEqual(
    sent,
    steps.flatMap((step) => [`mac ${step}`, `pc ${step}`]),
  );
});

test('a machine that has the version already takes no part', async () => {
  const { text, sent } = await update({ receive: NEW });
  assert.equal(text, `${MAC}\npc has version "1.1.0" now.`);
  assert.deepEqual(
    sent.filter((one) => one.startsWith('pc')),
    ['pc receive'],
  );
});

test('what keeps all machines at their version is named', async (t) => {
  const busy = { ...OLD, ok: false, running: ['chrome/job-57ab'] };
  assert.match((await update({ hold: busy })).text, /^Nothing was updated.*still running.*: pc\/chrome\/job-57ab$/);
  const full = { ...OLD, ok: false, why: 'no space left' };
  assert.match((await update({ receive: full })).text, /^Nothing was updated.*pc.*"no space left"/);
  const silent = await update({ sure: 'nothing' }, t);
  assert.match(silent.text, /^Nothing was updated on any machine, because pc did not answer in time/);
  assert.deepEqual(silent.sent.slice(-2), ['mac release', 'pc release']);
});

test('a machine that stays behind does not stop the others', async () => {
  const off = await update({ receive: new NotReached('No route to host') });
  assert.match(off.text, /^mac has version "1\.1\.0" now\.\npc could not be reached/);
  const closed = await update({ switch: { ...NEW, ok: false, why: 'chrome did not come back' } });
  assert.match(closed.text, /\npc has the new version, but its browser did not come back/);
  const failed = await update({ switch: { ...OLD, ok: false, why: 'the disk is full' } });
  assert.match(failed.text, /\npc was not updated: "the disk is full"/);
  const lost = await update({ switch: new NotReached('Broken pipe') });
  assert.match(lost.text, /\npc got the order to switch.*not known/);
});
