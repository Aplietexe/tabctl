// Questions of a page. While one is open the page stands still, and with it whoever opened the page.
// Each is answered once and told once: to the script that has the tab, or else to the next one that gets it.
import type { TabId } from './names.ts';
import { change, type Turn } from './tabs-turn.ts';
import type { AskedFact, Event, Question, Questions, Tab } from './tabs.ts';

const NOTHING_ASKED: Questions = { untold: [] };

export function asked(turn: Turn, { tab: id, kind, says, heard }: Event<'asked'>): void {
  const tab = turn.open.get(id);
  const link = tab?.link;
  // A listener is worth nothing once its script is over.
  const answer = heard && tab?.user.is === 'job' ? 'with a script' : 'open';
  const close = kind === 'beforeunload' ? tab?.closing : undefined;
  const question: Question = { kind, says, close, answer: { is: answer }, told: false };
  // The end of the last one went unheard if the connection was gone for a while.
  if (tab) change(turn, id, concluded(id, tab, 'unknown'));
  change(turn, id, {
    question,
    ...(link?.is === 'connecting' ? { link: { ...link, window: link.window && 'heard' } } : {}),
  });
  if (link) return;
  // Its closing was heard of first, in the reply to an order.
  if (turn.gone.has(id)) return tellOfGone(turn, factOf(id, question));
  // The extension only listens to tabs that agents use, so this is a window that one of their pages opened
  // and that has not been announced yet. If nobody answers, the page that opened it stands still too.
  const early = turn.early.get(id) ?? { ...NOTHING_ASKED, since: turn.now, removed: false };
  turn.early.set(id, { ...early, question: answered(turn, id, question, false) });
}

/** What was asked before anybody knew of the tab goes with the tab from here on. */
export function takeEarly(turn: Turn, id: TabId): Questions {
  const early = turn.early.get(id);
  if (!early) return NOTHING_ASKED;
  turn.early.set(id, { ...early, question: undefined, untold: [] });
  return { question: early.question, untold: early.untold };
}

export function questionClosed(turn: Turn, id: TabId, yes: boolean): void {
  const tab = turn.open.get(id);
  const early = turn.early.get(id);
  if (!yes && tab?.closing && tab.question?.close === tab.closing) change(turn, id, { closing: undefined });
  if (tab) change(turn, id, concluded(id, tab, yes ? 'yes' : 'no'));
  else if (early) turn.early.set(id, { ...early, ...concluded(id, early, yes ? 'yes' : 'no') });
}

export function suppressed(turn: Turn, { tab: id, kind, says }: Event<'suppressed'>): void {
  const fact: AskedFact = { is: 'asked', tab: id, kind, says, answer: 'no', by: 'other' };
  const tab = turn.open.get(id);
  const early = turn.early.get(id);
  if (tab) change(turn, id, { untold: [...tab.untold, fact] });
  else if (turn.gone.has(id)) tellOfGone(turn, fact);
  else {
    const known = early ?? { ...NOTHING_ASKED, since: turn.now, removed: false };
    turn.early.set(id, { ...known, untold: [...known.untold, fact] });
  }
}

function tellOfGone(turn: Turn, fact: AskedFact): void {
  const job = turn.gone.get(fact.tab)?.job;
  if (job !== undefined && turn.jobs.has(job)) turn.orders.push({ do: 'tell', job, fact });
}

export function scriptAnswers(turn: Turn, { tab: id, yes, text }: Event<'script answers'>): void {
  const question = turn.open.get(id)?.question;
  if (question?.answer.is !== 'with a script') return;
  const typed = question.kind === 'prompt' && text !== undefined ? { typed: text } : {};
  change(turn, id, { question: { ...question, answer: { is: 'sent', yes, by: 'script', ...typed } } });
  turn.orders.push({ do: 'answer', tab: id, yes, ...(text === undefined ? {} : { text }) });
}

/** Answer for the script, or for want of one. What a page of the person would lose is not ours to give up. */
export function answerOurselves(turn: Turn, id: TabId, tab: Tab, question: Question): void {
  const leave = question.kind === 'beforeunload' && tab.of === 'agents';
  const stays = !leave && tab.closing && question.close === tab.closing;
  change(turn, id, {
    question: answered(turn, id, question, leave),
    ...(stays ? { closing: undefined } : {}),
  });
}

function answered(turn: Turn, tab: TabId, question: Question, yes: boolean): Question {
  turn.orders.push({ do: 'answer', tab, yes });
  return { ...question, answer: { is: 'sent', yes, by: 'tabctl' } };
}

/** Otherwise it is a tab of the person that no script has to do with, and its questions are theirs. */
export const isUsed = (tab: Tab): boolean =>
  tab.of === 'agents' || tab.user.is !== 'nobody' || tab.closing !== undefined;

/** The question is over, or can no longer be seen. `result`: how it ended, if that is known not to be as we said. */
export function concluded(tab: TabId, { question, untold }: Questions, result?: AskedFact['answer']): Questions {
  if (!question || question.told || question.answer.is === 'open') return { question: undefined, untold };
  return { question: undefined, untold: [...untold, factOf(tab, question, result)] };
}

export function factOf(tab: TabId, question: Question, result?: AskedFact['answer']): AskedFact {
  const { kind, says, answer: given } = question;
  const about = { is: 'asked', tab, kind, says } as const;
  if (given.is !== 'sent') return { ...about, answer: result ?? 'unknown', by: 'other' };
  const sent = given.yes ? 'yes' : 'no';
  // Another answer than ours: somebody was faster.
  if (result && result !== sent) return { ...about, answer: result, by: 'other' };
  return { ...about, answer: sent, by: given.by, ...(given.typed === undefined ? {} : { typed: given.typed }) };
}
