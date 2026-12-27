// Watches what the core orders about jobs and says what is wrong with it. It knows what the scripts and the disk did, and
// what readers were told, but nothing of the core's state.
import type { JobEvent, JobOrder, ReaderId, Reply } from '../../../src/core/jobs.ts';
import type { JobId } from '../../../src/core/names.ts';
import { must } from './broken.ts';

const SECOND = 1000;
const HOUR = 3600 * SECOND;
type Order = JobOrder<string, string>;
export type Event = JobEvent<string, string>;

interface Truth {
  /** Not kept on disk. */
  call: string;
  readonly submitted: number;
  /** How often its script was started, in all versions of the program. */
  ran: number;
  notes: string[];
  /** Asked to stop. */
  stopped?: number | undefined;
  ended?: string;
  answer?: string;
  over?: number | undefined;
  /** When it could not be written down, or the program ended before it ran. So it need not run unless it is sent again. */
  refused?: number;
  /** The program ended before this job was over, or before that was known to be on disk. */
  cutShort: boolean;
  /** The last write of its file failed. */
  failed: boolean;
  /** A reader or an updater was told that all of it is on disk. */
  safe: boolean;
}
interface Reads {
  readonly job: JobId;
  readonly had: number;
  readonly until: number;
}
interface Update {
  readonly by: string;
  readonly reader: ReaderId;
  readonly since: number;
  readonly until: number;
  /** Sent before it began: these may still run. */
  readonly before: ReadonlySet<JobId>;
  ready: boolean;
  /** Told to switch, and it said yes. */
  leaves: boolean;
}

export class Judge {
  readonly jobs = new Map<JobId, Truth>();
  readonly readers = new Map<ReaderId, Reads>();
  /** Those who ask for a step of an update. */
  private readonly updaters = new Map<ReaderId, Extract<Event, { by: unknown }>>();
  private readonly interrupted = new Map<string, number>();
  private update: Update | undefined;
  private switching = false;
  private readonly disk: ReadonlyMap<JobId, string>;
  private readonly writing: ReadonlyMap<JobId, unknown>;
  constructor(disk: ReadonlyMap<JobId, string>, writing: ReadonlyMap<JobId, unknown>) {
    this.disk = disk;
    this.writing = writing;
  }

  everyone = (): ReaderId[] => [...this.readers.keys(), ...this.updaters.keys()];

  // ---- what happened

  heard(event: Event, now: number): void {
    // A program that is ending takes nothing on.
    if (event.on === 'submitted' && !this.switching) {
      const { job, call } = event;
      if (!this.jobs.has(job))
        this.jobs.set(job, { call, submitted: now, ran: 0, notes: [], cutShort: false, failed: false, safe: false });
      const early = this.interrupted.get(call);
      this.truth(job).call = call;
      if (!this.truth(job).ran && early !== undefined && now - early < 60 * SECOND) this.stops(job, now);
    }
    if (event.on === 'submitted' || event.on === 'collect')
      this.reads(event.reader, event.job, 'had' in event ? event.had : 0, now + event.waitMs);
    if (event.on === 'stop') {
      this.reads(event.reader, event.job, 0, now + 15 * SECOND);
      this.stops(event.job, now);
    }
    if (event.on === 'interrupt') {
      this.interrupted.set(event.call, now);
      for (const [job, { call }] of this.jobs) if (call === event.call) this.stops(job, now);
    }
    if (event.on === 'hung up') {
      this.readers.delete(event.reader);
      this.updaters.delete(event.reader);
      if (this.update?.reader === event.reader && !this.update.ready) this.update = undefined;
    }
    if ('by' in event) this.updaters.set(event.reader, event);
    if (event.on === 'hold' && !this.switching)
      this.update ??= {
        by: event.by,
        reader: event.reader,
        since: now,
        until: now + Math.min(event.forMs, 30 * SECOND),
        before: new Set(this.jobs.keys()),
        ready: false,
        leaves: false,
      };
    if (event.on === 'release' && this.update?.by === event.by) this.update = { ...this.update, until: now };
    if (event.on === 'replaced' && this.update?.leaves && now < this.update.since + 30 * SECOND)
      [this.switching, this.update] = [true, undefined];
    if (event.on === 'not saved' && !this.truth(event.job).ran) this.truth(event.job).refused ??= now;
    if (event.on === 'not saved' || event.on === 'saved') this.truth(event.job).failed = event.on === 'not saved';
    this.script(event, now);
  }

  private script(event: Event, now: number): void {
    if (event.on !== 'note' && event.on !== 'ended' && event.on !== 'answered') return;
    const truth = this.jobs.get(event.job);
    if (!truth?.ran || truth.over !== undefined) return;
    if (event.on === 'note' && truth.stopped === undefined) truth.notes.push(event.note);
    if (event.on === 'ended') truth.ended = event.how;
    if (event.on === 'answered') [truth.answer, truth.over] = [event.answer, now];
  }

  private truth(job: JobId): Truth {
    const truth = this.jobs.get(job);
    must(truth !== undefined, 'something is ordered for a job that nobody sent', { job });
    return truth;
  }
  private reads(reader: ReaderId, job: JobId, had: number, until: number): void {
    this.readers.set(reader, { job, had, until });
  }
  private stops(job: JobId, now: number): void {
    const truth = this.jobs.get(job);
    if (!truth || truth.over !== undefined) return;
    truth.stopped ??= now;
    if (!truth.ran) [truth.over, truth.safe] = [now, false];
  }

  passes(now: number): void {
    if (this.update && now >= this.update.since + 30 * SECOND) this.update = undefined;
    for (const [job, truth] of this.jobs) {
      if (truth.ran && truth.over === undefined && now - (truth.stopped ?? now) >= 10 * SECOND) truth.over = now;
      const waits =
        !truth.ran &&
        truth.over === undefined &&
        truth.refused === undefined &&
        !this.writing.has(job) &&
        !this.switching;
      must(!waits || now - truth.submitted <= 30 * SECOND, 'a script waits for an update for too long', { job, now });
    }
    for (const [reader, { until }] of this.readers) must(now < until, 'a reader waits too long', { reader, now });
  }

  /** The program ended. What was not on disk is lost, and whoever waited for an answer has none. `writing`: files that
   *  were being written at that moment. */
  ended(damaged: ReadonlySet<JobId>, writing: ReadonlySet<JobId>, now: number): void {
    for (const [job, truth] of this.jobs) {
      const text = this.disk.get(job);
      must(text !== undefined || !truth.ran, 'nothing is left of a job that ran', { job });
      if (text === undefined) {
        this.jobs.delete(job);
        continue;
      }
      if (damaged.has(job)) [truth.notes, truth.safe] = [[], false];
      const left = truth.notes.filter((note) => text.includes(`"${note}"`));
      const isWhole = left.length === truth.notes.length;
      must(isWhole || !truth.safe, 'notes are lost that were said to be saved', { job });
      must(isWhole || truth.failed || writing.has(job), 'notes are lost that nobody was writing down', { job });
      truth.notes = left;
      if (!truth.safe) truth.cutShort = true;
      truth.call = '';
      if (truth.ran) truth.over ??= now;
      else {
        truth.refused ??= now;
        // Was a stop on disk already? If nobody was told so, it can be lost.
        if (!truth.safe) truth.over = undefined;
      }
    }
    this.readers.clear();
    this.updaters.clear();
    this.interrupted.clear();
    [this.update, this.switching] = [undefined, false];
  }

  // ---- what the core orders

  ordered(order: Order, now: number): void {
    switch (order.do) {
      case 'run':
        return this.runs(order.job);
      case 'stop':
        return must(this.truth(order.job).stopped !== undefined, 'a script is stopped that nobody stopped', order);
      case 'save':
        return must(!this.writing.has(order.job), 'two writes of one file overlap', order);
      case 'forget': {
        const { refused = now, over = now, stopped = now } = this.truth(order.job);
        must(now - Math.min(refused, over, stopped) >= 24 * HOUR, 'a job is forgotten too early', order);
        return void this.jobs.delete(order.job);
      }
      case 'reply':
        if (this.updaters.has(order.to)) return this.updates(order.to, order.what, now);
        return this.tells(order.to, order.what, now);
      case 'end':
        return must(this.switching, 'it ends, and no new version is in use', order);
      case 'wake':
        return;
    }
  }

  private runs(job: JobId): void {
    const truth = this.truth(job);
    must(truth.ran === 0, 'a script runs twice', { job });
    // Unless the program ended before the stop was on disk, and nobody was told that it had worked.
    must(truth.stopped === undefined || truth.cutShort, 'a stopped script starts', { job });
    truth.stopped = truth.over = undefined;
    must(this.disk.has(job), 'a script runs that is not on disk', { job });
    const mayRun = !this.update || (this.update.before.has(job) && !this.update.ready);
    must(mayRun && !this.switching, 'a script starts during an update', { job });
    truth.ran++;
  }

  private tells(reader: ReaderId, what: Reply<string, string>, now: number): void {
    const asked = this.readers.get(reader);
    must(asked !== undefined, 'a reader is answered twice', what);
    this.readers.delete(reader);
    const { job, had, until } = asked;
    const truth = this.jobs.get(job);
    if (what.is === 'unknown job') return must(!truth, 'a job is forgotten', { job, truth });
    if (what.is === 'updating')
      return must(this.switching && !truth?.ran, 'told to send a script again that may have run', { job, truth });
    must(what.is === 'job' && truth !== undefined, 'told something about another job', what);
    must(what.notes.join() === truth.notes.slice(had).join(), 'told other notes than those not seen yet', {
      job,
      had,
      told: what.notes,
      truth: truth.notes,
    });
    must(what.had === truth.notes.length, 'told a wrong number of notes', { what, truth });
    if (what.now === 'running' || what.now === 'waiting' || what.now === 'stopping') {
      must(truth.over === undefined || !truth.ran, 'told that a job goes on that is over', { what, truth });
      return must(now >= until, 'answered before there is an answer', { what, until, now });
    }
    must(this.isHow(what.now, truth, now), 'told a wrong end', { what, truth });
    must(what.answer === truth.answer || (truth.cutShort && what.answer === undefined), 'told a wrong answer', {
      what,
      truth,
    });
    if (what.saved) truth.safe = this.isSaved(job, { ...truth, answer: what.answer });
  }

  private isSaved(job: JobId, { notes, answer }: Pick<Truth, 'notes'> & { answer?: string | undefined }): true {
    const text = this.disk.get(job) ?? '';
    must(
      [...notes, ...(answer === undefined ? [] : [answer])].every((one) => text.includes(`"${one}"`)),
      'told that an answer is saved, and it is not',
      { job, text },
    );
    return true;
  }

  private isHow(how: string, { ran, stopped, ended, over, cutShort }: Truth, now: number): boolean {
    if (how === 'never ran') return ran === 0;
    if (how === 'cancelled') return ran === 0 && stopped !== undefined;
    if (how === 'restart') return cutShort;
    if (how === 'stopped' && stopped !== undefined && now - stopped >= 10 * SECOND) return true;
    return ran === 1 && over !== undefined && how === ended;
  }

  private updates(reader: ReaderId, what: Reply<string, string>, now: number): void {
    const asked = this.updaters.get(reader);
    this.updaters.delete(reader);
    const its = asked && this.update?.by === asked.by ? this.update : undefined;
    if (asked?.on === 'release') {
      if (its) this.update = undefined;
      return must(what.is === 'ready', 'a release is refused', what);
    }
    if (what.is === 'ready') {
      must(its !== undefined, 'ready for an update that nobody waits for', { asked });
      if (asked?.on !== 'hold') {
        must(its.ready, 'ready, and scripts still ran', { asked });
        if (asked?.on !== 'switch') return;
        must(what.leftMs === its.since + 30 * SECOND - now, 'told a wrong time that is left', what);
        its.leaves = true;
        return;
      }
      for (const [job, truth] of this.jobs) {
        if (!truth.ran || truth.cutShort) continue;
        must(truth.over !== undefined, 'ready, and scripts still ran', { job, truth });
        truth.safe = this.isSaved(job, truth);
      }
      its.ready = true;
      return;
    }
    must(what.is === 'not ready', 'an updater is told about a job', what);
    const { why } = what;
    if (why.is === 'other update') return must(this.switching || this.update?.reader !== reader, 'its own update', why);
    if (why.is === 'too late') return must(!its?.ready, 'too late, and it still waits', { asked, now });
    must(its !== undefined && asked?.on === 'hold', 'told of scripts that nobody waits for', { asked, why });
    if (why.is === 'busy') {
      must(now >= its.until, 'told too early that scripts still run', { why, now });
      must(why.jobs.length > 0, 'told of no job', why);
      for (const job of why.jobs) must(!this.truth(job).safe, 'told to wait for a job that is saved', { job });
    }
    this.update = undefined;
  }
}
