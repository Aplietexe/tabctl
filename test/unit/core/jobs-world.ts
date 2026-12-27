// Agents, scripts, a disk and people who update around the core's jobs. Anything can happen in any order; jobs-judge.ts
// watches.
import type * as Saving from '../../../src/core/jobs-saved.ts';
import type * as Core from '../../../src/core/jobs.ts';
import type { JobId } from '../../../src/core/names.ts';
import type { UpdateId } from '../../../src/core/jobs-hold.ts';
import { must } from './broken.ts';
import { Judge, type Event } from './jobs-judge.ts';

export type JobsCore = Pick<typeof Core, 'step'> & Pick<typeof Saving, 'start' | 'write'>;

const SECOND = 1000;
const HOUR = 3600 * SECOND;
const text = (x: unknown) => (typeof x === 'string' ? x : undefined);

export class World {
  now = 1_000_000_000;
  readonly disk = new Map<JobId, string>();
  readonly writing = new Map<JobId, string>();
  readonly judge = new Judge(this.disk, this.writing);
  /** Scripts that run, or whose report is being made. */
  readonly scripts = new Map<JobId, { stage: 'running' | 'ended' }>();
  /** What connectors have sent and have no answer to yet, with their calls. */
  readonly sent = new Map<JobId, string>();
  ending = false;
  private readonly core: JobsCore;
  private state: Core.Jobs<string, string>;
  private wake: number | undefined;
  private count = 0;

  constructor(core: JobsCore) {
    this.core = core;
    this.state = this.begin(new Set(), new Set());
  }

  private begin(damaged: ReadonlySet<JobId>, writing: ReadonlySet<JobId>): Core.Jobs<string, string> {
    for (const job of damaged) this.disk.set(job, this.disk.get(job)?.slice(0, 40) ?? '');
    const files = [...this.disk].map(([job, all]) => ({ job, text: all }));
    this.judge.ended(damaged, writing, this.now);
    const [state, orders] = this.core.start(files, { note: text, answer: text }, this.now);
    this.state = state;
    for (const order of orders) this.carryOut(order);
    return state;
  }

  feed(event: Event): void {
    this.judge.heard(event, this.now);
    const [state, orders] = this.core.step(this.state, event, this.now);
    this.state = state;
    for (const order of orders) this.carryOut(order);
    this.judge.passes(this.now);
  }

  private carryOut(order: Core.JobOrder<string, string>): void {
    const asked = order.do === 'reply' ? this.judge.readers.get(order.to)?.job : undefined;
    this.judge.ordered(order, this.now);
    if (order.do === 'run') this.scripts.set(order.job, { stage: 'running' });
    if (order.do === 'save') this.writing.set(order.job, this.core.write(this.state, order.job));
    // No connector asks for an answer for longer than that.
    if (order.do === 'forget') for (const list of [this.disk, this.sent]) list.delete(order.job);
    if (order.do === 'end') this.ending = true;
    if (order.do === 'wake') this.wake = order.at;
    if (asked && order.do === 'reply' && order.what.is !== 'updating') this.sent.delete(asked);
  }

  wait(ms: number): void {
    const until = this.now + ms;
    for (let i = 0; this.wake !== undefined && this.wake <= until; i++) {
      must(i < 1000, 'it wakes without end');
      this.now = Math.max(this.now, this.wake);
      this.wake = undefined;
      this.feed({ on: 'time' });
    }
    this.now = until;
    this.judge.passes(this.now);
  }

  // ---- agents

  private reader = () => ++this.count as Core.ReaderId;
  submits(call: string): void {
    const job = `job${++this.count}` as JobId;
    this.sent.set(job, call);
    this.sends(job, call);
  }
  /** Again, if the answer got lost. */
  sends(job: JobId, call: string, waitMs = 50 * SECOND): void {
    this.feed({ on: 'submitted', job, call: call as Core.CallId, reader: this.reader(), waitMs });
  }
  collects(job: JobId, had: number, waitMs: number): void {
    this.feed({ on: 'collect', job, reader: this.reader(), had, waitMs });
  }
  stops = (job: JobId): void => this.feed({ on: 'stop', job, reader: this.reader() });
  updates(on: 'hold' | 'sure' | 'release' | 'switch', by: string): void {
    const its = { by: by as UpdateId, reader: this.reader() };
    this.feed(on === 'hold' ? { on, ...its, forMs: 20 * SECOND } : { on, ...its });
  }

  // ---- scripts and the disk

  prints(job: JobId): void {
    this.feed({ on: 'note', job, note: `note${++this.count}` });
  }
  /** Its script ends, and the next time its report is there. */
  goesOn(job: JobId, how: 'finished' | 'failed' | 'frozen' = 'finished'): void {
    const script = this.scripts.get(job);
    if (script?.stage === 'ended') {
      this.scripts.delete(job);
      return this.feed({ on: 'answered', job, answer: `answer${++this.count}` });
    }
    if (!script) return;
    script.stage = 'ended';
    const isStopped = this.judge.jobs.get(job)?.stopped !== undefined && this.count % 3;
    this.feed({ on: 'ended', job, how: isStopped ? 'stopped' : how });
  }
  writes(job: JobId, fails: boolean): void {
    const all = this.writing.get(job);
    if (all === undefined) return;
    this.writing.delete(job);
    if (!fails) this.disk.set(job, all);
    this.feed(fails ? { on: 'not saved', job, why: 'the disk is full' } : { on: 'saved', job });
  }

  /** The program ends, and another begins. */
  ends(damaged: ReadonlySet<JobId>): void {
    // Files are replaced whole: the old one or the new one is there.
    for (const [job, all] of this.writing) if (++this.count % 2) this.disk.set(job, all);
    const writing = new Set(this.writing.keys());
    this.writing.clear();
    this.scripts.clear();
    this.ending = false;
    this.wake = undefined;
    this.begin(damaged, writing);
  }

  /** Everything has its turn. What must have happened by then? */
  finish(): void {
    if (this.ending) this.ends(new Set());
    for (let i = 0; i < 4; i++) {
      for (let busy = true; busy;) {
        busy = this.writing.size > 0 || this.scripts.size > 0;
        for (const job of this.writing.keys()) this.writes(job, false);
        for (const job of this.scripts.keys()) this.goesOn(job);
      }
      this.wait(31 * SECOND);
      for (const [job, call] of this.sent) this.sends(job, call);
    }
    must(this.sent.size === 0, 'a script never gets an answer', [...this.sent]);
    must(this.judge.readers.size === 0, 'a reader never gets an answer', [...this.judge.readers]);
    for (const [job, { ran, stopped, refused }] of this.judge.jobs)
      must(ran === 1 || stopped !== undefined || refused !== undefined, 'a script never ran', { job });
    this.wait(25 * HOUR);
    must(this.disk.size === 0, 'a file is never removed', [...this.disk]);
  }
}

// ---- what can happen

type Move = (world: World, a: number, b: number) => void;
const some = <T>(of: Iterable<T>, pick: number): T | undefined => {
  const all = [...of];
  return all[pick % (all.length || 1)];
};
const withJob =
  (of: (world: World) => Iterable<JobId>, act: (world: World, job: JobId, b: number) => void): Move =>
  (world, a, b) => {
    const job = some(of(world), a);
    if (job) act(world, job, b);
  };
const known = (world: World) => [...world.judge.jobs.keys()].toReversed().slice(0, 5);
const scripts = (world: World) => world.scripts.keys();
const writing = (world: World) => world.writing.keys();
const STEPS = ['hold', 'hold', 'sure', 'switch', 'switch', 'release'] as const;

/** Each with how often it happens. */
export const MOVES: { readonly [name: string]: readonly [number, Move] } = {
  'a script is sent': [6, (world, a) => world.submits(`call${a % 6}`)],
  'a script is sent again': [
    2,
    (world, a) => ((one) => one && world.sends(...one))(some([...world.sent].toReversed(), a)),
  ],
  'an answer is collected': [4, withJob(known, (world, job, b) => world.collects(job, b % 3, (b >> 2) * 10 * SECOND))],
  'a script is stopped': [2, withJob(known, (world, job) => world.stops(job))],
  'a call is interrupted': [2, (world, a) => world.feed({ on: 'interrupt', call: `call${a % 6}` as Core.CallId })],
  'a reader hangs up': [
    2,
    (world, a) => ((reader) => reader && world.feed({ on: 'hung up', reader }))(some(world.judge.everyone(), a)),
  ],
  'it prints': [5, withJob(scripts, (world, job) => world.prints(job))],
  'it goes on': [
    8,
    withJob(scripts, (world, job, b) => world.goesOn(job, (['finished', 'failed', 'frozen'] as const)[b % 3])),
  ],
  'a file is written': [12, withJob(writing, (world, job, b) => world.writes(job, b === 0))],
  'a step of an update': [6, (world, a, b) => world.updates(STEPS[a % 6]!, b % 4 ? 'u1' : 'u2')],
  'the new version is in use': [2, (world) => world.feed({ on: 'replaced' })],
  'the program is replaced': [2, (world) => world.ending && world.ends(new Set())],
  'the program ends': [1, (world, a) => world.ends(new Set(a % 3 ? [] : [...world.disk.keys()].slice(-1)))],
  'a second passes': [2, (world) => world.wait(SECOND)],
  'six seconds pass': [2, (world) => world.wait(6 * SECOND)],
  'half a minute passes': [1, (world) => world.wait(30 * SECOND)],
  'a day passes': [1, (world) => world.wait(24 * HOUR)],
};
