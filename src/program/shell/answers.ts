// What a job's reader is told. Everything that a script left was cleaned before it was kept, and names have no secrets.
import type { NotReady } from '../../core/jobs-hold.ts';
import { recent } from '../../core/jobs.ts';
import type { Jobs, Reply, Status } from '../../core/jobs.ts';
import { changed, line, Name, Shown, Word, write } from '../../shared/answer.ts';
import type { Draft } from '../../shared/answer.ts';
import { sayAll } from '../../shared/facts.ts';
import type { Fact } from '../../shared/facts.ts';
import type { Listed } from '../../shared/facts/job.ts';
import type { JobId, TabId } from '../../shared/names.ts';
import type { Answer, Part } from '../../shared/wire.ts';
import { isNotKept } from '../kept.ts';
import type { Final, Note } from '../kept.ts';

export interface Around {
  readonly at: string;
  readonly version: string;
  readonly stop?: 'ended before' | 'stopped now' | undefined;
}

export const BLOCKED = 'blocked';

const plain = (drafts: readonly Draft[]): readonly Part[] => write(drafts, (text) => text);
const said = (...facts: readonly Fact[]): readonly Part[] => plain(sayAll(facts));

export function answerTo(reply: Reply<Note, Final>, around: Around): Answer {
  const { at, version } = around;
  switch (reply.is) {
    case 'job':
      return ofJob(reply, around);
    case 'unknown job':
      return {
        ok: false,
        unknownJob: true,
        parts: said({ about: 'job', is: 'not known', job: Name.job(at, reply.job) }),
      };
    case 'updating':
      return { ok: false, again: 'updating', version, parts: [] };
    case 'ready':
      return { ok: true, parts: [], version, ...(reply.leftMs !== undefined && { leftMs: reply.leftMs }) };
    case 'not ready':
      return { ok: false, parts: plain(notReady(reply.why)), version };
  }
}

/** An updating command of any version reads this: one line for each job that runs, or a text with another reason. */
function notReady(why: NotReady): readonly Draft[] {
  switch (why.is) {
    case 'busy':
      return why.jobs.map((job) => line`job-${new Word(job, 40)}`);
    case 'not saved':
      return [new Shown(`the answer of job-${why.job} could not be saved: ${why.why}`)];
    case 'other update':
      return [new Shown('another update is under way')];
    case 'too late':
      return [new Shown('its scripts did not wait any longer')];
  }
}

type OfJob = Extract<Reply<Note, Final>, { is: 'job' }>;

function ofJob(reply: OfJob, { at, stop }: Around): Answer {
  const { now, had, notes } = reply;
  const job = Name.job(at, reply.job);
  if (now === 'waiting' || now === 'running' || now === 'stopping') {
    const forMs = Date.now() - reply.since;
    const facts = said({ about: 'job', is: 'still running', job, rest: Name.job(at, reply.job, had), forMs });
    return { ...withNotes(true, notes, facts), running: { job: reply.job, had } };
  }
  if (stop === 'ended before') return { ok: true, parts: said({ about: 'job', is: 'already over', job }) };
  if (stop) return { ok: true, parts: said(stopped(reply, at)) };
  if (now === 'never ran') {
    if (reply.why === undefined) return { ok: false, again: 'starting', neverRan: true, parts: [] };
    return { ok: false, parts: said({ about: 'call', is: 'failed', error: reply.why }) };
  }
  if (now === 'cancelled') return { ok: false, parts: said({ about: 'call', is: 'interrupted before' }) };
  if (reply.answer) return withNotes(reply.answer.ok, [...notes, ...reply.answer.notes], []);
  return withNotes(false, notes, said(withoutAnswer(reply, at)));
}

function stopped(reply: OfJob, at: string): Fact {
  const job = Name.job(at, reply.job);
  // When even the report timed out, we cannot rule out code still running in a page.
  const tabs = !reply.answer && reply.now === 'stopped' ? [] : reply.answer?.pageCode;
  const pageCode = tabs?.map((tab) => Name.tab(at, tab));
  return { about: 'job', is: 'stopped', job, afterMs: ranFor(reply), by: 'agent', pageCode };
}

function withoutAnswer(reply: OfJob, at: string): Fact {
  if (reply.now === 'stopped') return stopped(reply, at);
  const job = Name.job(at, reply.job);
  const files = reply.notes.filter((note) => 'file' in note).length;
  const notes = reply.notes.length - files;
  return {
    about: 'job',
    is: 'lost',
    job,
    why: reply.why === BLOCKED ? 'blocked by a command' : 'restart',
    startedAgoMs: Date.now() - reply.since,
    notes,
    files,
  };
}

const ranFor = ({ since }: Status<Note, Final>): number => Date.now() - since;

function withNotes(ok: boolean, notes: readonly Note[], more: readonly Part[]): Answer {
  const said = notes.filter((note, at) => !isNotKept(note) || !notes.slice(0, at).some(isNotKept));
  const parts = said.flatMap((note) => ('line' in note || 'text' in note ? [changed(note, (words) => words)] : []));
  const files = notes.flatMap((note) => ('file' in note ? [note.file] : []));
  const images = notes.flatMap((note) => ('image' in note ? [note.image] : []));
  return {
    ok,
    parts: [...parts, ...more],
    ...(files.length && { files }),
    ...(images.length && { images }),
    ...(notes.some(({ onlyInMemory }) => onlyInMemory) && { onlyInMemory: true }),
  };
}

const STATES = {
  waiting: 'running',
  running: 'running',
  stopping: 'running',
  finished: 'finished',
  failed: 'failed',
  frozen: 'failed',
  stopped: 'stopped',
  cancelled: 'stopped',
  restart: 'lost in a restart',
  'never ran': 'never ran',
} as const satisfies Record<Status<Note, Final>['now'], Listed['state']>;

export function listed(state: Jobs<Note, Final>, at: string, tabsOf: (job: JobId) => readonly TabId[]): Answer {
  const jobs = recent(state, 21);
  if (!jobs.length) return { ok: true, parts: [] };
  const drafts = sayAll([{ about: 'job', is: 'list', jobs: jobs.map((job) => row(job, at, tabsOf(job.job))) }]);
  return { ok: true, parts: plain(drafts) };
}

function row({ job, now, since, notes, answer }: Status<Note, Final>, at: string, has: readonly TabId[]): Listed {
  const last = notes.findLast((note) => 'text' in note && !note.onlyInMemory);
  return {
    job: Name.job(at, job),
    state: STATES[now],
    startedAgoMs: Date.now() - since,
    tabs: (answer?.tabs ?? has).map((tab) => Name.tab(at, tab)),
    lastNote: last && 'text' in last ? last.text : undefined,
  };
}
