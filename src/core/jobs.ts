// What tabctl decides about jobs, and about an update as one program sees it. Every script is a job.
//
// Events and the time go in, a new state and orders come out. The shell carries out each order and feeds back what came
// of it. `Note` and `Answer` are only passed on. Whatever may not reach a file has to be taken out of them before.
import type { JobId, Time } from './names.ts';
import { hungUp, step as stepOfUpdate, type Hold, type NotReady, type UpdateId } from './jobs-hold.ts';
import { answered, ended, noted, reads, settle, stop, submitted, written } from './jobs-life.ts';
import { STOPPED, sweep, wakeAt } from './jobs-time.ts';
import { change, statusOf, type Turn } from './jobs-turn.ts';

/** The shell's number for one request. Each is answered exactly once, unless its reader hangs up. */
export type ReaderId = number & { readonly __reader: never };
/** One call of a harness, as the person sees it. */
export type CallId = string & { readonly __call: never };

/** How a job ended. */
export type How =
  | 'finished'
  | 'failed'
  /** It ran without ever giving way, and was ended for the others. */
  | 'frozen'
  | 'stopped'
  /** Stopped before it ran. */
  | 'cancelled'
  /** The program ended while it ran, mostly because the browser did. */
  | 'restart'
  /** For no fault of its own. It is safe to send again, also under the same number. */
  | 'never ran';

export type Life<Answer> =
  /** For an update. */
  | { readonly is: 'waiting' }
  /** It is being written down. It runs only then, or it could run again after a restart. */
  | { readonly is: 'starting' }
  | { readonly is: 'running' }
  /** The script is over, and its report is being made. */
  | { readonly is: 'reporting'; readonly how: How }
  | { readonly is: 'stopping'; readonly how: How; readonly since: Time }
  | {
      readonly is: 'over';
      readonly how: How;
      readonly at: Time;
      /** Missing if the program ended before there was one, or if its report took too long after a stop. */
      readonly answer?: Answer | undefined;
      readonly why?: string | undefined;
    };

/** What a file says of a job, as far as it can change. */
export interface Written<Note> {
  readonly stage: 'waiting' | 'begun' | How;
  readonly notes: readonly Note[];
}
export type Disk<Note> =
  | { readonly is: 'nothing' }
  | ({ readonly is: 'writing' } & Written<Note>)
  | ({ readonly is: 'written' } & Written<Note>)
  | ({ readonly is: 'failed'; readonly why: string } & Written<Note>);

export interface Reader {
  readonly to: ReaderId;
  /** How many notes it has seen already. */
  readonly had: number;
  readonly until: Time;
}
export interface Job<Note, Answer> {
  readonly since: Time;
  readonly call?: CallId | undefined;
  readonly life: Life<Answer>;
  readonly notes: readonly Note[];
  readonly disk: Disk<Note>;
  readonly readers: readonly Reader[];
}

export interface Jobs<Note, Answer> {
  readonly jobs: ReadonlyMap<JobId, Job<Note, Answer>>;
  /** Calls that the person interrupted. Their scripts may arrive later than that. */
  readonly interrupted: ReadonlyMap<CallId, Time>;
  readonly hold: Hold;
  readonly wake?: Time | undefined;
}

export type JobEvent<Note, Answer> =
  // Agents. `waitMs`: after that long they get what there is so far.
  | {
      readonly on: 'submitted';
      readonly job: JobId;
      readonly call: CallId;
      readonly reader: ReaderId;
      readonly waitMs: number;
    }
  | {
      readonly on: 'collect';
      readonly job: JobId;
      readonly reader: ReaderId;
      readonly had: number;
      readonly waitMs: number;
    }
  | { readonly on: 'stop'; readonly job: JobId; readonly reader: ReaderId }
  | { readonly on: 'interrupt'; readonly call: CallId }
  | { readonly on: 'hung up'; readonly reader: ReaderId }
  // The script. After `ended` comes `answered`, once its report is made.
  | { readonly on: 'note'; readonly job: JobId; readonly note: Note }
  | { readonly on: 'ended'; readonly job: JobId; readonly how: 'finished' | 'failed' | 'frozen' | 'stopped' }
  | { readonly on: 'answered'; readonly job: JobId; readonly answer: Answer }
  // The disk.
  | { readonly on: 'saved'; readonly job: JobId }
  | { readonly on: 'not saved'; readonly job: JobId; readonly why: string }
  // The updating command.
  | { readonly on: 'hold'; readonly by: UpdateId; readonly reader: ReaderId; readonly forMs: number }
  | { readonly on: 'sure' | 'release' | 'switch'; readonly by: UpdateId; readonly reader: ReaderId }
  /** The new version is the one in use now. */
  | { readonly on: 'replaced' }
  | { readonly on: 'time' };

export interface Status<Note, Answer> {
  readonly job: JobId;
  readonly since: Time;
  readonly now: 'waiting' | 'running' | 'stopping' | How;
  readonly notes: readonly Note[];
  readonly answer?: Answer | undefined;
  readonly why?: string | undefined;
}
export type Reply<Note, Answer> =
  /** `notes` are those that this reader has not seen, and `had` how many there are by now. `saved`: all of it is on disk. */
  | ({ readonly is: 'job'; readonly had: number; readonly saved: boolean } & Status<Note, Answer>)
  | { readonly is: 'unknown job'; readonly job: JobId }
  /** It did not run. Send it again in a moment, to the new version. */
  | { readonly is: 'updating'; readonly job: JobId }
  /** `leftMs`: how long a program that promised to end waits for the new version. */
  | { readonly is: 'ready'; readonly leftMs?: number }
  | { readonly is: 'not ready'; readonly why: NotReady };

export type JobOrder<Note, Answer> =
  /** Write `write(state, job)` in place of what was there. */
  | { readonly do: 'save'; readonly job: JobId }
  | { readonly do: 'run'; readonly job: JobId }
  /** Cut it off, or the report that is being made of it. Nothing of it goes on. Then say `ended` and `answered`. */
  | { readonly do: 'stop'; readonly job: JobId }
  /** Its file goes, and whatever else was kept for it. */
  | { readonly do: 'forget'; readonly job: JobId }
  | { readonly do: 'reply'; readonly to: ReaderId; readonly what: Reply<Note, Answer> }
  /** End this program. The browser starts the new version. */
  | { readonly do: 'end' }
  | { readonly do: 'wake'; readonly at: Time };

export function step<Note, Answer>(
  state: Jobs<Note, Answer>,
  event: JobEvent<Note, Answer>,
  now: Time,
): readonly [Jobs<Note, Answer>, readonly JobOrder<Note, Answer>[]] {
  const turn: Turn<Note, Answer> = {
    now,
    jobs: new Map(state.jobs),
    interrupted: new Map(state.interrupted),
    hold: state.hold,
    orders: [],
  };
  sweep(turn);
  happened(turn, event);
  settle(turn);
  sweep(turn);
  const { jobs, interrupted, hold, orders } = turn;
  const wake = wakeAt(turn);
  if (wake !== undefined && wake !== state.wake) orders.push({ do: 'wake', at: wake });
  return [{ jobs, interrupted, hold, wake }, orders];
}

function happened<Note, Answer>(turn: Turn<Note, Answer>, event: JobEvent<Note, Answer>): void {
  switch (event.on) {
    case 'submitted':
      return submitted(turn, event);
    case 'collect':
      return reads(turn, event.job, { to: event.reader, had: event.had, until: turn.now + event.waitMs });
    case 'stop':
      reads(turn, event.job, { to: event.reader, had: 0, until: turn.now + STOPPED });
      return stop(turn, event.job);
    case 'interrupt':
      turn.interrupted.set(event.call, turn.now);
      for (const [id, { call }] of turn.jobs) if (call === event.call) stop(turn, id);
      return;
    case 'hung up':
      for (const [id, { readers }] of turn.jobs)
        if (readers.some(({ to }) => to === event.reader))
          change(turn, id, { readers: readers.filter(({ to }) => to !== event.reader) });
      return hungUp(turn, event.reader);
    case 'note':
      return noted(turn, event.job, event.note);
    case 'ended':
      return ended(turn, event.job, event.how);
    case 'answered':
      return answered(turn, event.job, event.answer);
    case 'saved':
    case 'not saved':
      return written(turn, event.job, event.on === 'saved' ? undefined : event.why);
    case 'hold':
    case 'sure':
    case 'release':
    case 'switch':
    case 'replaced':
      return stepOfUpdate(turn, event);
    case 'time':
      return;
  }
}

/** The newest first. */
export const recent = <Note, Answer>(state: Jobs<Note, Answer>, count: number): readonly Status<Note, Answer>[] =>
  [...state.jobs]
    .map(([id, job]) => statusOf(id, job))
    .toSorted((a, b) => b.since - a.since)
    .slice(0, count);
