import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import * as core from '../../../src/core/rollout.ts';
import type { MachineId, Report, Rollout, RolloutEvent, Step } from '../../../src/core/rollout.ts';
import { howMany } from './play.ts';
import { playRollout } from './rollout-play.ts';

void test('no order of events breaks a promise about an update of all machines', () =>
  playRollout(core, howMany(1000)));

const SECOND = 1000;
const mac = 'mac' as MachineId;
const pc = 'pc' as MachineId;

class Command {
  private state: Rollout;
  /** What it orders, in short. */
  readonly sent: string[] = [];
  report: Report | undefined;
  constructor() {
    const [state, orders] = core.start([mac, pc], 0);
    this.state = state;
    this.take(orders);
  }
  private take(orders: readonly core.RolloutOrder[]): void {
    for (const order of orders) {
      if (order.do === 'send') this.sent.push(`${order.machine} ${order.step}`);
      if (order.do === 'report') this.report = order.report;
    }
  }
  at(now: number, event: RolloutEvent): this {
    const [state, orders] = core.step(this.state, event, now);
    this.state = state;
    this.take(orders);
    return this;
  }
  did(now: number, step: Step, ...machines: MachineId[]): this {
    for (const machine of machines) this.at(now, { on: 'did', machine, step });
    return this;
  }
}

void describe('an update of all machines', () => {
  void test('takes each step only once every machine has done the one before', () => {
    const command = new Command();
    for (const step of ['receive', 'hold', 'sure'] as const) {
      const { length } = command.did(1, step, mac).sent;
      assert.deepEqual(command.sent.slice(-2), [`mac ${step}`, `pc ${step}`]);
      assert.equal(command.did(2, step, pc).sent.length, length + 2);
    }
    command.did(3, 'switch', mac, pc);
    assert.deepEqual(command.report, { is: 'switched', switched: [mac, pc], behind: [], unknown: [] });
  });

  void test('names the machine that is off and updates the others', () => {
    const command = new Command().at(0, { on: 'lost', machine: pc, why: 'it is off' });
    for (const step of ['receive', 'hold', 'sure', 'switch'] as const) command.did(1, step, mac);
    const behind = [{ machine: pc, why: 'it is off' }];
    assert.deepEqual(command.report, { is: 'switched', switched: [mac], behind, unknown: [] });
  });

  void test('changes nothing if a script still runs on one of them', () => {
    const command = new Command().did(1, 'receive', mac, pc).did(2, 'hold', mac);
    const because = { machine: pc, why: 'job-57ab still runs' };
    command.at(18 * SECOND, { on: 'refused', step: 'hold', ...because });
    assert.deepEqual(command.sent.slice(-2), ['mac release', 'pc release']);
    command.did(19 * SECOND, 'release', mac, pc);
    assert.deepEqual(command.report, { is: 'nothing changed', because, off: [] });
  });

  void test('says so if it cannot know whether a machine switched', () => {
    const command = new Command();
    for (const step of ['receive', 'hold', 'sure'] as const) command.did(1, step, mac, pc);
    command.did(2, 'switch', mac).at(3, { on: 'lost', machine: pc, why: 'the connection broke' });
    const unknown = [{ machine: pc, why: 'the connection broke' }];
    assert.deepEqual(command.report, { is: 'switched', switched: [mac], behind: [], unknown });
  });

  void test('is over before scripts have waited for half a minute', () => {
    const command = new Command().did(0, 'receive', mac, pc).did(1, 'hold', mac, pc).did(2, 'sure', mac);
    command.at(24 * SECOND, { on: 'time' }).at(29 * SECOND, { on: 'time' });
    const because = { machine: pc, why: 'it did not answer' };
    assert.deepEqual(command.report, { is: 'nothing changed', because, off: [] });
    assert.ok(!command.sent.includes('mac switch'));
  });
});
