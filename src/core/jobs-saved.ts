// Jobs outlive the program, each in a file of its own.
import { settle } from './jobs-life.ts';
import { sweep, wakeAt } from './jobs-time.ts';
import { stageOf, type Turn } from './jobs-turn.ts';
import type { How, Job, JobOrder, Jobs } from './jobs.ts';
import type { JobId, Time } from './names.ts';

/** `text`: whatever is in the file. */
export interface JobFile {
  readonly job: JobId;
  readonly text: unknown;
}
/** What the core only passes on, it cannot check either. */
export interface Parsers<Note, Answer> {
  readonly note: (x: unknown) => Note | undefined;
  readonly answer: (x: unknown) => Answer | undefined;
}

/** `forDisk`: what may be saved of each. */
export function write<Note, Answer>(
  state: Jobs<Note, Answer>,
  id: JobId,
  forDisk: { note(note: Note): unknown; answer(answer: Answer): unknown } = { note: (x) => x, answer: (x) => x },
): string {
  const job = state.jobs.get(id);
  if (!job) return '';
  const { since, life } = job;
  const notes = job.notes.map((note) => forDisk.note(note));
  if (life.is !== 'over') return JSON.stringify({ since, stage: stageOf(life), notes });
  const { how, at, why } = life;
  const answer = life.answer && forDisk.answer(life.answer);
  return JSON.stringify({ since, stage: how, at, why, notes, answer });
}

/** The program begins. What ran when the last one ended has ended with it, and `why` is known at times. */
export function start<Note, Answer>(
  files: readonly JobFile[],
  parse: Parsers<Note, Answer>,
  now: Time,
  why?: string,
): readonly [Jobs<Note, Answer>, readonly JobOrder<Note, Answer>[]] {
  const jobs = files.map(({ job, text }) => [job, read(text, parse, now, why)] as const);
  const turn: Turn<Note, Answer> = {
    now,
    jobs: new Map(jobs.toSorted(([, a], [, b]) => a.since - b.since)),
    interrupted: new Map(),
    hold: { is: 'off' },
    orders: [],
  };
  settle(turn);
  sweep(turn);
  const { interrupted, hold, orders } = turn;
  const wake = wakeAt(turn);
  if (wake !== undefined) orders.push({ do: 'wake', at: wake });
  return [{ jobs: turn.jobs, interrupted, hold, wake }, orders];
}

function read<Note, Answer>(text: unknown, parse: Parsers<Note, Answer>, now: Time, ended?: string): Job<Note, Answer> {
  const { since, stage, at, why, notes, answer } = parsed(text);
  const known = (Array.isArray(notes) ? notes : []).flatMap((note) => parse.note(note) ?? []);
  if (isHow(stage) && isTime(at)) {
    const reason = typeof why === 'string' ? why : undefined;
    const life = { is: 'over', how: stage, at: Math.min(at, now), answer: parse.answer(answer), why: reason } as const;
    return {
      since: isTime(since) ? since : at,
      life,
      notes: known,
      disk: { is: 'written', stage, notes: known },
      readers: [],
    };
  }
  // A file that cannot be read still says that its number was used. That it ended is yet to be written down.
  const how = stage === 'waiting' ? 'never ran' : 'restart';
  const life = { is: 'over', how, at: now, why: how === 'restart' ? ended : undefined } as const;
  return { since: isTime(since) ? since : now, life, notes: known, disk: { is: 'nothing' }, readers: [] };
}

function parsed(text: unknown): Record<string, unknown> {
  try {
    const x: unknown = typeof text === 'string' ? JSON.parse(text) : undefined;
    return typeof x === 'object' && x !== null ? (x as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const isTime = (x: unknown): x is Time => typeof x === 'number' && Number.isFinite(x);
const ENDS: ReadonlySet<unknown> = new Set<How>([
  'finished',
  'failed',
  'frozen',
  'stopped',
  'cancelled',
  'restart',
  'never ran',
]);
const isHow = (x: unknown): x is How => ENDS.has(x);
