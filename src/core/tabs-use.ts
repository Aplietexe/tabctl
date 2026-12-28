// Who may use a tab. One script at a time, and it has the tab until it is over.
import { HOUR, type JobId, type TabId } from './names.ts';
import { answerOurselves, factOf, isUsed, takeEarly } from './tabs-questions.ts';
import { whereItWas } from './tabs-secret.ts';
import { change, connect, jobOf, refuse, type Turn } from './tabs-turn.ts';
import type { Event, Gone, Lost, Tab, Waiting } from './tabs.ts';

/** When agents leave a tab open and say nothing else. */
export const UNUSED = 2 * HOUR;

export function wanted(turn: Turn, { ask, job, tab: name }: Event<'wanted'>): void {
  if (!turn.jobs.has(job)) return refuse(turn, ask, { is: 'over' });
  const before = turn.again.get(name);
  if (before) {
    turn.again.delete(name);
    return refuse(turn, ask, { is: 'number again', tab: name, address: whereItWas(before) });
  }
  const one: Waiting = { ask, job, since: turn.now };
  const gone = turn.gone.get(name);
  if (gone) return comeBack(turn, one, name, gone);
  if (turn.early.get(name)?.removedAt !== undefined) return refuse(turn, ask, { is: 'no such tab', tab: name });
  if (!turn.open.has(name)) {
    // One of the person's, or none at all. Connecting shows which.
    const user = { is: 'nobody', since: turn.now } as const;
    turn.open.set(name, { ...blank, of: 'person', address: '', user, ...takeEarly(turn, name) });
  }
  change(turn, name, { waiting: [...(turn.open.get(name)?.waiting ?? []), one] });
}

export function wantedNew(turn: Turn, { ask, job }: Event<'wanted new'>): void {
  if (!turn.jobs.has(job)) return refuse(turn, ask, { is: 'over' });
  turn.making.set(ask, job);
  turn.orders.push({ do: 'create', for: { is: 'new', ask } });
}

export const blank: Omit<Tab, 'of' | 'address' | 'user'> = {
  link: { is: 'resting' },
  waiting: [],
  untold: [],
  idle: UNUSED,
  listened: false,
  secret: false,
};

/** What follows from the state of a tab, whatever has just changed in it. */
export function serve(turn: Turn, id: TabId): void {
  promiseNext(turn, id);
  answerOpen(turn, id);
  // An answer can have stopped it from closing.
  promiseNext(turn, id);
  grantOwn(turn, id);
}

function promiseNext(turn: Turn, id: TabId): void {
  const tab = turn.open.get(id);
  if (!tab?.waiting.length || tab.closing) return;
  const waiting = tab.waiting.filter(({ ask, lost }) => {
    if (!lost) return true;
    refuse(turn, ask, { ...lost, ...newest(turn, lost.tab), is: 'reopened', now: id });
    return false;
  });
  if (waiting.length !== tab.waiting.length) change(turn, id, { waiting });
  const next = waiting[0];
  if (tab.user.is === 'nobody' && next) change(turn, id, { user: { is: 'promised', job: next.job, since: turn.now } });
}

function answerOpen(turn: Turn, id: TabId): void {
  const tab = turn.open.get(id);
  if (tab?.question?.answer.is === 'open' && isUsed(tab)) answerOurselves(turn, id, tab, tab.question);
}

function grantOwn(turn: Turn, id: TabId): void {
  const tab = turn.open.get(id);
  const job = tab && jobOf(tab);
  if (!tab || !job) return;
  if (tab.user.is === 'job') tellUntold(turn, id, job);
  const [own, waiting] = split(tab.waiting, job);
  if (!own.length || tab.closing) return;
  if (tab.link.is === 'resting') return connect(turn, id);
  if (tab.link.is !== 'ready') return;
  const user = tab.user.is === 'job' ? tab.user : ({ is: 'job', job, since: turn.now } as const);
  change(turn, id, { waiting, user, address: tab.meanwhile ?? tab.address, meanwhile: undefined });
  for (const { ask } of own) turn.orders.push({ do: 'grant', ask, tab: id });
  tellUntold(turn, id, job);
}

function tellUntold(turn: Turn, id: TabId, job: JobId): void {
  for (const fact of turn.open.get(id)?.untold ?? []) turn.orders.push({ do: 'tell', job, fact });
  change(turn, id, { untold: [] });
}

/** A script ended or was stopped: nothing of it goes on, and its tabs are free. */
export function over(turn: Turn, job: JobId): void {
  if (!turn.jobs.delete(job)) return;
  for (const [ask, of] of turn.making)
    if (of === job) {
      turn.making.delete(ask);
      refuse(turn, ask, { is: 'over' });
    }
  for (const [id, gone] of turn.gone) {
    if (gone.how.is !== 'lost' || gone.how.next.is !== 'opening') continue;
    const [mine, askers] = split(gone.how.next.askers, job);
    if (!mine.length) continue;
    for (const { ask } of mine) refuse(turn, ask, { is: 'over' });
    turn.gone.set(id, { ...gone, how: { ...gone.how, next: { ...gone.how.next, askers } } });
  }
  for (const [id, tab] of turn.open) {
    const [mine, waiting] = split(tab.waiting, job);
    for (const { ask } of mine) refuse(turn, ask, { is: 'over' });
    if (mine.length) change(turn, id, { waiting });
    if (jobOf(tab) === job) free(turn, id);
  }
}

const split = <T extends { readonly job: JobId }>(all: readonly T[], job: JobId): [T[], T[]] => [
  all.filter((one) => one.job === job),
  all.filter((one) => one.job !== job),
];

function free(turn: Turn, id: TabId): void {
  const tab = turn.open.get(id);
  if (!tab) return;
  if (tab.user.is === 'job') tellAtEnd(turn, id, tab, tab.user.job);
  change(turn, id, { user: { is: 'nobody', since: turn.now } });
  serve(turn, id);
}

/** The script will not hear of the tab again, so an open question is answered and told now. */
export function tellAtEnd(turn: Turn, id: TabId, tab: Tab, job: JobId): void {
  tellUntold(turn, id, job);
  if (tab.question?.answer.is === 'with a script') answerOurselves(turn, id, tab, tab.question);
  const question = turn.open.get(id)?.question;
  if (!question || question.told) return;
  turn.orders.push({ do: 'tell', job, fact: factOf(id, question) });
  change(turn, id, { question: { ...question, told: true } });
}

/** The page of a name that was lost is opened again, once, whoever asks. No script runs in it. */
export function comeBack(turn: Turn, one: Waiting, name: TabId, old: Gone): void {
  const { how } = old;
  const address = whereItWas(old);
  if (how.is === 'closed')
    return refuse(turn, one.ask, { is: 'closed', tab: one.lost?.tab ?? name, by: how.by, address });
  const lost: Lost = one.lost ?? { tab: name, because: how.because, idle: how.idle, address };
  const last = newest(turn, name);
  const tab = turn.open.get(last.now);
  if (tab?.closing) return change(turn, last.now, { waiting: [...tab.waiting, { ...one, lost }] });
  const gone = turn.gone.get(last.now);
  if (!gone) return refuse(turn, one.ask, { is: 'reopened', ...last, ...lost });
  if (gone.how.is === 'closed')
    return refuse(turn, one.ask, { is: 'closed', tab: name, by: gone.how.by, address: whereItWas(gone) });
  const opening = gone.how.next.is === 'opening' ? gone.how.next : ({ is: 'opening', askers: [] } as const);
  if (gone.how.next.is !== 'opening') turn.orders.push({ do: 'create', for: { is: 'lost', tab: last.now } });
  const next = { ...opening, askers: [...opening.askers, { ...one, lost }] };
  turn.gone.set(last.now, { ...gone, how: { ...gone.how, next } });
}

/** Where a name leads, through tabs that were each opened again under a new one. */
function newest(turn: Turn, name: TabId, trouble?: string): { readonly now: TabId; readonly trouble?: string } {
  const how = turn.gone.get(name)?.how;
  const next = how?.is === 'lost' && how.next.is === 'opened' ? how.next : undefined;
  // The file it was read from may have been cut short after this name.
  if (next && (turn.open.has(next.tab) || turn.gone.has(next.tab))) return newest(turn, next.tab, next.trouble);
  return { now: name, ...(trouble === undefined ? {} : { trouble }) };
}
