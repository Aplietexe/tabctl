// One program in an update of all machines. New scripts wait while the running ones finish and their answers are saved.
// Then it is ready, and says so again shortly before the switch, when every machine is asked whether it still is. Told to
// switch, it promises to end. It does so only once the new version is in use, so an updater that dies in between leaves a
// program that works.
import { SECOND, type JobId, type Time } from './names.ts';
import type { JobEvent, ReaderId } from './jobs.ts';
import { change, isWritten, reply, type Turn } from './jobs-turn.ts';

/** Two people can update at once, or one twice. What one of them orders does not count for the other. */
export type UpdateId = string & { readonly __update: never };

/** Scripts are still running, or their answers are being written. The updater waits `until` then. */
interface Gathering {
  readonly is: 'gathering';
  readonly by: UpdateId;
  readonly reader: ReaderId;
  readonly until: Time;
  readonly limit: Time;
}
export type Hold =
  | { readonly is: 'off' }
  | Gathering
  | { readonly is: 'held'; readonly by: UpdateId; readonly limit: Time }
  /** It has promised to end. Until the new version is in use, scripts go on waiting. */
  | { readonly is: 'leaving'; readonly by: UpdateId; readonly limit: Time }
  /** This program is ending. */
  | { readonly is: 'switching' };

export type NotReady =
  /** These still run. Wait for them or stop them. */
  | { readonly is: 'busy'; readonly jobs: readonly JobId[] }
  /** Its answer could not be written, and an update would lose it. */
  | { readonly is: 'not saved'; readonly job: JobId; readonly why: string }
  | { readonly is: 'other update' }
  /** Its scripts did not wait any longer, or never waited for this update. */
  | { readonly is: 'too late' };

/** As long as scripts ever wait, whatever becomes of the updater. */
const LIMIT = 30 * SECOND;

type Step<Note, Answer> = Extract<JobEvent<Note, Answer>, { on: 'hold' | 'sure' | 'release' | 'switch' | 'replaced' }>;

export function step<Note, Answer>(turn: Turn<Note, Answer>, event: Step<Note, Answer>): void {
  const { hold, now } = turn;
  if (event.on === 'replaced') return hold.is === 'leaving' ? end(turn) : undefined;
  const { by, reader } = event;
  if (event.on === 'hold') {
    if (hold.is !== 'off') return reply(turn, reader, { is: 'not ready', why: { is: 'other update' } });
    turn.hold = { is: 'gathering', by, reader, until: now + Math.min(event.forMs, LIMIT), limit: now + LIMIT };
    // The disk may have room again.
    for (const [id, { disk }] of turn.jobs) if (disk.is === 'failed') change(turn, id, { disk: { is: 'nothing' } });
    return;
  }
  const isIts = 'by' in hold && hold.by === by;
  if (event.on === 'release') {
    if (isIts && hold.is === 'gathering') holdOver(turn, hold);
    if (isIts) turn.hold = { is: 'off' };
    return reply(turn, reader, { is: 'ready' });
  }
  if (!isIts || hold.is === 'gathering') return reply(turn, reader, { is: 'not ready', why: { is: 'too late' } });
  if (event.on === 'sure') return reply(turn, reader, { is: 'ready' });
  turn.hold = { ...hold, is: 'leaving' };
  reply(turn, reader, { is: 'ready', leftMs: hold.limit - now });
}

/** Those that waited run once, in the new version: whoever sent them sends them there. */
function end<Note, Answer>(turn: Turn<Note, Answer>): void {
  turn.hold = { is: 'switching' };
  for (const [id, { life, readers }] of turn.jobs) {
    if (life.is !== 'waiting') continue;
    for (const { to } of readers) reply(turn, to, { is: 'updating', job: id });
    change(turn, id, { readers: [] });
  }
  turn.orders.push({ do: 'end' });
}

/** Is everything finished and saved? */
export function gather<Note, Answer>(turn: Turn<Note, Answer>): void {
  const { hold } = turn;
  if (hold.is !== 'gathering' || busy(turn).length) return;
  turn.hold = { is: 'held', by: hold.by, limit: hold.limit };
  reply(turn, hold.reader, { is: 'ready' });
}

const busy = <Note, Answer>({ jobs }: Turn<Note, Answer>): JobId[] =>
  [...jobs]
    .filter(([, job]) => job.life.is !== 'waiting' && !(job.life.is === 'over' && isWritten(job)))
    .map(([id]) => id);

/** The updater does not wait any longer. */
export function holdOver<Note, Answer>(turn: Turn<Note, Answer>, { reader }: Gathering): void {
  turn.hold = { is: 'off' };
  reply(turn, reader, { is: 'not ready', why: { is: 'busy', jobs: busy(turn) } });
}

export function hungUp<Note, Answer>(turn: Turn<Note, Answer>, reader: ReaderId): void {
  if (turn.hold.is === 'gathering' && turn.hold.reader === reader) turn.hold = { is: 'off' };
}

/** The answer of a job could not be written, and an update would lose it. */
export function unsaved<Note, Answer>(turn: Turn<Note, Answer>, job: JobId, why: string): void {
  if (turn.hold.is !== 'gathering') return;
  const { reader } = turn.hold;
  turn.hold = { is: 'off' };
  reply(turn, reader, { is: 'not ready', why: { is: 'not saved', job, why } });
}
