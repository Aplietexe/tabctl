// One turn of the jobs: a copy that the rules may change, and the orders so far.
import type { JobId, Time } from './names.ts';
import type { Hold } from './jobs-hold.ts';
import type { CallId, Job, JobOrder, Life, ReaderId, Reply, Status, Written } from './jobs.ts';

export interface Turn<Note, Answer> {
  readonly now: Time;
  readonly jobs: Map<JobId, Job<Note, Answer>>;
  readonly interrupted: Map<CallId, Time>;
  hold: Hold;
  readonly orders: JobOrder<Note, Answer>[];
}

export function change<Note, Answer>(turn: Turn<Note, Answer>, id: JobId, to: Partial<Job<Note, Answer>>): void {
  const job = turn.jobs.get(id);
  if (job) turn.jobs.set(id, { ...job, ...to });
}

export function reply<Note, Answer>(turn: Turn<Note, Answer>, to: ReaderId, what: Reply<Note, Answer>): void {
  turn.orders.push({ do: 'reply', to, what });
}

export const stageOf = (life: Life<unknown>): Written<unknown>['stage'] =>
  life.is === 'over' ? life.how : life.is === 'waiting' ? 'waiting' : 'begun';

/** Has the disk had its say about how things stand now? */
export const isWritten = ({ life, notes, disk }: Job<unknown, unknown>): boolean =>
  (disk.is === 'written' || disk.is === 'failed') && disk.stage === stageOf(life) && disk.notes === notes;

export function statusOf<Note, Answer>(job: JobId, { since, life, notes }: Job<Note, Answer>): Status<Note, Answer> {
  if (life.is === 'over') return { job, since, now: life.how, notes, answer: life.answer, why: life.why };
  return { job, since, now: life.is === 'waiting' || life.is === 'stopping' ? life.is : 'running', notes };
}
export function statusFor<Note, Answer>(id: JobId, job: Job<Note, Answer>, had: number): Reply<Note, Answer> {
  const { length } = job.notes;
  const saved = job.disk.is === 'written' && isWritten(job);
  return { is: 'job', ...statusOf(id, job), notes: job.notes.slice(had), had: length, saved };
}
