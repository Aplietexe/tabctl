// The life of a job: written down, run, reported on, saved.
import { gather, unsaved } from './jobs-hold.ts';
import type { How, JobEvent, Life, Reader } from './jobs.ts';
import { change, isWritten, reply, stageOf, statusFor, type Turn } from './jobs-turn.ts';
import type { JobId } from './names.ts';

/** A number that is known is not run again: its answer may have been lost on the way. */
export function submitted<Note, Answer>(
  turn: Turn<Note, Answer>,
  { job: id, call, reader, waitMs }: Extract<JobEvent<Note, Answer>, { on: 'submitted' }>,
): void {
  const { life, disk = { is: 'nothing' } as const, readers = [] } = turn.jobs.get(id) ?? {};
  if (!life || neverRan(life)) {
    if (turn.hold.is === 'switching') return reply(turn, reader, { is: 'updating', job: id });
    turn.jobs.set(id, { since: turn.now, call, life: { is: 'waiting' }, notes: [], disk, readers });
    if (turn.interrupted.has(call)) stop(turn, id);
  }
  reads(turn, id, { to: reader, had: 0, until: turn.now + waitMs });
}

const neverRan = (life: Life<unknown>): boolean => life.is === 'over' && life.how === 'never ran';

export function reads<Note, Answer>(turn: Turn<Note, Answer>, id: JobId, reader: Reader): void {
  const job = turn.jobs.get(id);
  if (!job) return reply(turn, reader.to, { is: 'unknown job', job: id });
  if (job.life.is === 'waiting' && turn.hold.is === 'switching')
    return reply(turn, reader.to, { is: 'updating', job: id });
  change(turn, id, { readers: [...job.readers, reader] });
}

export function stop<Note, Answer>(turn: Turn<Note, Answer>, id: JobId): void {
  const life = turn.jobs.get(id)?.life;
  if (!life) return;
  // Also if it is over, because it could be sent again.
  if (life.is === 'waiting' || life.is === 'starting' || neverRan(life))
    change(turn, id, { life: { is: 'over', how: 'cancelled', at: turn.now } });
  if (life.is !== 'running' && life.is !== 'reporting') return;
  // Its script can have ended already. Then only the report is cut short.
  const how = life.is === 'reporting' ? life.how : 'stopped';
  change(turn, id, { life: { is: 'stopping', how, since: turn.now } });
  turn.orders.push({ do: 'stop', job: id });
}

export function noted<Note, Answer>(turn: Turn<Note, Answer>, id: JobId, note: Note): void {
  const job = turn.jobs.get(id);
  if (job?.life.is === 'running' || job?.life.is === 'reporting') change(turn, id, { notes: [...job.notes, note] });
}

export function ended<Note, Answer>(turn: Turn<Note, Answer>, id: JobId, how: How): void {
  const life = turn.jobs.get(id)?.life;
  if (life?.is === 'running') change(turn, id, { life: { is: 'reporting', how } });
  // It was faster than the stop.
  if (life?.is === 'stopping') change(turn, id, { life: { ...life, how } });
}

export function answered<Note, Answer>(turn: Turn<Note, Answer>, id: JobId, answer: Answer): void {
  const life = turn.jobs.get(id)?.life;
  if (life?.is === 'reporting' || life?.is === 'stopping')
    change(turn, id, { life: { is: 'over', how: life.how, at: turn.now, answer } });
}

export function written<Note, Answer>(turn: Turn<Note, Answer>, id: JobId, why: string | undefined): void {
  const { disk, life } = turn.jobs.get(id) ?? {};
  if (disk?.is !== 'writing') return;
  change(turn, id, { disk: why === undefined ? { ...disk, is: 'written' } : { ...disk, is: 'failed', why } });
  if (why !== undefined && life?.is === 'over') unsaved(turn, id, why);
}

/** What follows from the state, whatever has just changed in it. */
export function settle<Note, Answer>(turn: Turn<Note, Answer>): void {
  for (const [id, { life }] of turn.jobs) {
    if (life.is === 'waiting' && turn.hold.is === 'off') change(turn, id, { life: { is: 'starting' } });
    begin(turn, id);
    save(turn, id);
    tell(turn, id);
  }
  gather(turn);
}

function begin<Note, Answer>(turn: Turn<Note, Answer>, id: JobId): void {
  const job = turn.jobs.get(id);
  if (job?.life.is !== 'starting' || !isWritten(job)) return;
  if (job.disk.is === 'failed') {
    const { why } = job.disk;
    return change(turn, id, { life: { is: 'over', how: 'never ran', at: turn.now, why } });
  }
  change(turn, id, { life: { is: 'running' } });
  turn.orders.push({ do: 'run', job: id });
}

/** One write at a time for each job: a second one could be overtaken by the first. */
function save<Note, Answer>(turn: Turn<Note, Answer>, id: JobId): void {
  const job = turn.jobs.get(id);
  if (!job || job.disk.is === 'writing' || isWritten(job)) return;
  change(turn, id, { disk: { is: 'writing', stage: stageOf(job.life), notes: job.notes } });
  turn.orders.push({ do: 'save', job: id });
}

/** An answer that is not on disk yet could still be lost with the program. */
function tell<Note, Answer>(turn: Turn<Note, Answer>, id: JobId): void {
  const job = turn.jobs.get(id);
  if (job?.life.is !== 'over' || !isWritten(job)) return;
  for (const reader of job.readers) reply(turn, reader.to, statusFor(id, job, reader.had));
  if (job.readers.length) change(turn, id, { readers: [] });
}
