// Updating commands, machines, and connections between them that are slow and break. On each machine is the core's own
// program (jobs.ts), because the two have to fit together. Anything can happen in any order, and the world watches.
import type { UpdateId } from '../../../src/core/jobs-hold.ts';
import { start as startJobs } from '../../../src/core/jobs-saved.ts';
import { step as stepJobs, type CallId, type JobEvent, type JobOrder, type ReaderId } from '../../../src/core/jobs.ts';
import type { JobId } from '../../../src/core/names.ts';
import type * as Core from '../../../src/core/rollout.ts';
import { must } from './broken.ts';
import type { Moves } from './play.ts';

export type RolloutCore = Pick<typeof Core, 'start' | 'step' | 'FINISH'>;

const SECOND = 1000;
const NAMES = ['mac', 'pc', 'wsl'] as Core.MachineId[];

/** One program, with a disk that always works. */
class Machine {
  readonly name: Core.MachineId;
  readonly runs = new Map<JobId, number>();
  /** Sent, and neither started nor sent back: since when. */
  readonly waits = new Map<JobId, number>();
  /** Those that ask for steps of an update. */
  private readonly askers = new Map<ReaderId, (ok: boolean, why: string) => void>();
  private state = startJobs<string, string>([], { note: () => undefined, answer: () => undefined }, 0)[0];
  private count = 0;

  constructor(name: Core.MachineId) {
    this.name = name;
  }
  feed(event: JobEvent<string, string>, now: number): void {
    const [state, orders] = stepJobs(this.state, event, now);
    this.state = state;
    for (const order of orders) this.carryOut(order, now);
  }
  private carryOut(order: JobOrder<string, string>, now: number): void {
    if (order.do === 'save') return this.feed({ on: 'saved', job: order.job }, now);
    if (order.do === 'run') {
      this.waits.delete(order.job);
      this.runs.set(order.job, (this.runs.get(order.job) ?? 0) + 1);
    }
    if (order.do !== 'reply') return;
    const { what } = order;
    this.askers.get(order.to)?.(what.is === 'ready', what.is === 'not ready' ? what.why.is : '');
    this.askers.delete(order.to);
  }
  sends(job: JobId, now: number): void {
    this.waits.set(job, now);
    this.feed({ on: 'submitted', job, call: '' as CallId, reader: this.reader(), waitMs: 0 }, now);
  }
  ends(job: JobId, now: number): void {
    this.feed({ on: 'ended', job, how: 'finished' }, now);
    this.feed({ on: 'answered', job, answer: '' }, now);
  }
  private reader = () => ++this.count as ReaderId;
  updates(on: 'hold' | 'sure' | 'release' | 'switch', by: string, now: number, forMs: number, then: Then): void {
    const reader = this.reader();
    this.askers.set(reader, then);
    const its = { by: by as UpdateId, reader };
    this.feed(on === 'hold' ? { on, ...its, forMs } : { on, ...its }, now);
  }
  /** Another program begins, after a switch or because the browser was closed. Whoever sent a script sends it again. */
  begins(now: number): void {
    for (const then of this.askers.values()) then(false, 'the browser was closed');
    this.askers.clear();
    [this.state] = startJobs<string, string>([], { note: () => undefined, answer: () => undefined }, now);
    for (const job of this.waits.keys()) this.sends(job, now);
  }
}
type Then = (ok: boolean, why: string) => void;

interface Line {
  readonly machine: Machine;
  readonly to: Core.Step[];
  readonly from: Exclude<Core.RolloutEvent, { on: 'time' }>[];
  open: boolean;
  /** What the command has heard that it did. */
  readonly did: Set<Core.Step>;
  refused: boolean;
  /** What the command has told it. */
  readonly sent: Core.Step[];
  /** It had not answered when the update was given up. */
  silent: boolean;

  /** In truth. */
  switched: boolean;
}
interface Update {
  readonly id: string;
  readonly lines: Map<Core.MachineId, Line>;
  state: Core.Rollout | undefined;
  wake: number;
  report?: Core.Report;
}

export class World {
  now = 0;
  readonly machines = NAMES.map((name) => new Machine(name));
  readonly updates: Update[] = [];
  private readonly core: RolloutCore;
  private jobs = 0;
  constructor(core: RolloutCore) {
    this.core = core;
  }

  // ---- the commands

  /** `off`: none, or one of the machines. */
  begins(off: number): void {
    const line = (machine: Machine): Line => ({
      machine,
      to: [],
      from: [],
      open: true,
      did: new Set(),
      refused: false,
      silent: false,
      sent: [],
      switched: false,
    });
    const lines = new Map(this.machines.map((machine) => [machine.name, line(machine)]));
    const update: Update = { id: `u${this.updates.length}`, lines, state: undefined, wake: Infinity };
    this.updates.push(update);
    this.take(update, this.core.start(NAMES, this.now));
    const [, one] = [...lines][off] ?? [];
    if (one) this.breaks(update, one, false);
  }
  private feed(update: Update, event: Core.RolloutEvent): void {
    if (update.state) this.take(update, this.core.step(update.state, event, this.now));
  }
  private take(update: Update, [state, orders]: ReturnType<RolloutCore['step']>): void {
    update.state = state;
    for (const order of orders) {
      must(!update.report, 'something is ordered after the report', order);
      if (order.do === 'wake') update.wake = order.at;
      if (order.do === 'report') this.reports(update, order.report);
      if (order.do !== 'send') continue;
      const line = this.line(update, order.machine);
      if (order.step === 'switch') this.isAgreed(update, line);
      if (order.step === 'release') line.silent = line.sent.some((step) => !line.did.has(step));
      line.sent.push(order.step);
      if (line.open) line.to.push(order.step);
    }
  }
  private line(update: Update, machine: Core.MachineId): Line {
    const line = update.lines.get(machine);
    must(line !== undefined, 'a machine that nobody has', { machine });
    return line;
  }

  // ---- the connections

  lines = (which: 'to' | 'from'): [Update, Line][] =>
    this.updates.flatMap((one) =>
      [...one.lines.values()].filter((line) => line[which].length).map((line) => [one, line] as [Update, Line]),
    );

  arrives(update: Update, line: Line, ok = true): void {
    const step = line.to.shift();
    if (!step) return;
    const { machine } = line;
    const says: Then = (did, why) => {
      if (step === 'switch' && did) line.switched = true;
      if (line.open) line.from.push({ machine: machine.name, step, ...(did ? { on: 'did' } : { on: 'refused', why }) });
      if (step === 'switch' && did) machine.begins(this.now);
    };
    if (step === 'receive') says(ok, 'the disk is full');
    else machine.updates(step, update.id, this.now, this.core.FINISH, says);
  }
  answers(update: Update, line: Line): void {
    const event = line.from.shift();
    if (!event) return;
    if (event.on === 'did') line.did.add(event.step);
    if (event.on === 'refused' && !line.sent.includes('switch')) line.refused = true;
    this.feed(update, event);
  }
  /** `arrive`: what was sent before still gets there, and only the answers are lost. */
  breaks(update: Update, line: Line, arrive: boolean): void {
    if (!line.open) return;
    while (arrive && line.to.length) this.arrives(update, line);
    line.open = false;
    for (const list of [line.to, line.from]) list.length = 0;
    this.feed(update, { on: 'lost', machine: line.machine.name, why: 'it is off' });
  }

  // ---- scripts and time

  sends = (machine: Machine): void => machine.sends(`job${++this.jobs}` as JobId, this.now);

  wait(ms: number): void {
    const until = this.now + ms;
    while (this.now < until) {
      this.now = Math.min(until, this.now + SECOND);
      for (const machine of this.machines) machine.feed({ on: 'time' }, this.now);
      for (const update of this.updates) if (update.wake <= this.now) this.feed(update, { on: 'time' });
      for (const { waits } of this.machines)
        for (const [job, since] of waits) must(this.now - since <= 30 * SECOND, 'a script waits for too long', { job });
    }
  }

  // ---- what must hold

  /** Nobody is told to switch before every machine that is there has said that it still waits. */
  private isAgreed({ lines }: Update, told: Line): void {
    for (const { machine, open, did, refused } of lines.values())
      must(!open || (did.has('sure') && !refused), 'a machine is told to switch while another does not wait', {
        told: told.machine.name,
        other: machine.name,
      });
  }

  private reports(update: Update, report: Core.Report): void {
    update.report = report;
    const lines = [...update.lines.values()];
    const state = (machine: Core.MachineId) => this.line(update, machine);
    if (report.is === 'nothing changed') {
      must(!lines.some(({ switched }) => switched), 'told that nothing changed, and a machine switched', report);
      for (const { open, sent } of lines)
        must(
          !open || !sent.includes('hold') || sent.includes('release'),
          'scripts are left waiting for nothing',
          report,
        );
      for (const { machine } of report.off)
        must(!state(machine).open, 'told that a machine is off that is there', report);
      for (const { machine, open } of lines)
        must(
          open || report.off.some((one) => one.machine === machine.name),
          'a machine that is off is not named',
          report,
        );
      if (!report.because)
        return must(!lines.some(({ open }) => open), 'nothing changed, and nobody knows why', report);
      const { refused, silent } = state(report.because.machine);
      return must(refused || silent, 'blames the wrong machine', report);
    }
    const { switched, behind, unknown } = report;
    must(switched.length + behind.length + unknown.length === lines.length, 'a machine is not named', report);
    for (const machine of switched)
      must(state(machine).switched, 'told that a machine switched, and it did not', report);
    for (const { machine } of behind)
      must(!state(machine).switched, 'told that a machine stayed behind, and it switched', report);
    for (const { machine } of unknown)
      must(state(machine).sent.includes('switch'), 'whether it switched is known', report);
  }

  /** Everything has its turn. What must have happened by then? */
  finish(): void {
    const settle = () => {
      for (let busy = true; busy;) {
        const [to, from] = [this.lines('to'), this.lines('from')];
        for (const [update, line] of to) this.arrives(update, line);
        for (const [update, line] of from) this.answers(update, line);
        busy = to.length + from.length > 0;
      }
    };
    settle();
    this.wait(31 * SECOND);
    settle();
    for (const update of this.updates) must(update.report !== undefined, 'an update never ends', { id: update.id });
    // Whatever became of the updates, scripts run again, and each has run once.
    for (const machine of this.machines) {
      const before = machine.runs.size;
      this.sends(machine);
      must(machine.runs.size === before + 1, 'scripts still wait after the update', { machine: machine.name });
      for (const [job, times] of machine.runs) must(times === 1, 'a script runs twice', { job });
    }
    must(this.machines.reduce((sum, { runs }) => sum + runs.size, 0) === this.jobs, 'a script never ran');
  }
}

// ---- what can happen

const pick = <T>(of: readonly T[], n: number): T | undefined => of[n % (of.length || 1)];
const arrives = (world: World, a: number, ok = true) => {
  const one = pick(world.lines('to'), a);
  if (one) world.arrives(...one, ok);
};
const answers = (world: World, a: number) => {
  const one = pick(world.lines('from'), a);
  if (one) world.answers(...one);
};

export const MOVES: Moves<World> = {
  'an update begins': [2, (world, a) => world.updates.filter(({ report }) => !report).length < 2 && world.begins(a)],
  'an order arrives': [12, (world, a, b) => arrives(world, a, b > 0)],
  'an answer arrives': [12, (world, a) => answers(world, a)],
  'a connection breaks': [
    2,
    (world, a, b) => {
      const update = world.updates.at(-1);
      const line = pick([...(update?.lines.values() ?? [])], a);
      if (update && line) world.breaks(update, line, b % 2 > 0);
    },
  ],
  'a script is sent': [4, (world, a) => ((one) => one && world.sends(one))(pick(world.machines, a))],
  'a script ends': [
    3,
    (world, a, b) => {
      const machine = pick(world.machines, a);
      const job = machine && pick([...machine.runs.keys()].slice(-3), b);
      if (job) machine.ends(job, world.now);
    },
  ],
  'the browser is closed': [1, (world, a) => pick(world.machines, a)?.begins(world.now)],
  'a second passes': [4, (world) => world.wait(SECOND)],
  'six seconds pass': [2, (world) => world.wait(6 * SECOND)],
  'half a minute passes': [1, (world) => world.wait(30 * SECOND)],
};
