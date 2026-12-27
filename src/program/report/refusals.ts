import type { AskedFact, Refusal, StoodStill } from '../../core/tabs.ts';
import type { Name } from '../../shared/answer.ts';
import type { Fact } from '../../shared/facts.ts';
import type { Ran } from '../../shared/facts/common.ts';
import type { Question } from '../../shared/facts/page.ts';
import type { JobId, TabId } from '../../shared/names.ts';

export interface Names {
  tab(tab: TabId): Name;
  job(job: JobId): Name;
}
/** What may be said of a tab now. Nothing when it is not there, or marked secret. */
export type Now = (tab: TabId) => Promise<{ address: string; title: string; complete: boolean } | false | undefined>;

export async function factsOf(why: Refusal, ran: Ran, names: Names, now: Now): Promise<readonly Fact[]> {
  switch (why.is) {
    case 'in use': {
      const forMs = Date.now() - why.since;
      return [{ about: 'tab', is: 'busy', ran, tab: names.tab(why.tab), job: names.job(why.by), forMs }];
    }
    case 'no such tab':
      return [{ about: 'tab', is: 'missing', ran, tab: names.tab(why.tab) }];
    case 'closed':
      return [{ about: 'tab', is: 'closed', ran, tab: names.tab(why.tab), by: why.by, address: why.address }];
    case 'silent':
      return [{ about: 'tab', is: 'silent', ran, tab: names.tab(why.tab) }];
    case 'not connected':
      return [{ about: 'tab', is: 'not connected', ran, tab: names.tab(why.tab), error: why.why }];
    case 'no new tab':
      return [{ about: 'tab', is: 'not made', ran, error: why.why }];
    case 'not reopened':
    case 'reopened': {
      const was = names.tab(why.tab);
      const { address } = why;
      const gone = why.because === 'idle' && why.idle !== 'never' ? { unusedMs: why.idle } : 'restart';
      if (why.is === 'not reopened')
        return [{ about: 'tab', is: 'not opened again', ran, was, why: gone, address, error: why.why }];
      const tab = await now(why.now);
      const known = tab && { address: tab.address, title: tab.title };
      const page = !tab ? 'unknown' : known && tab.complete ? { known } : 'pending';
      return [{ about: 'tab', is: 'opened again', ran, was, now: names.tab(why.now), why: gone, address, page }];
    }
    case 'number again':
      return [{ about: 'tab', is: 'number again', ran, tab: names.tab(why.tab), address: why.address }];
    case 'over':
      return [];
  }
}

export const questionFact = (fact: AskedFact, names: Names, typed: string, closed: boolean): Fact => ({
  about: 'page',
  is: 'question',
  tab: names.tab(fact.tab),
  closed,
  question: questionOf(fact, typed),
});

export function factOfWindow({ address, became }: StoodStill, names: Names): Fact {
  if (became.is === 'opened again') {
    const tab = names.tab(became.now);
    return { about: 'window', is: 'opened again', what: 'window', stuckOn: 'question', address, tab };
  }
  const why = became.is === 'closed' ? became.why : undefined;
  const now = why === undefined ? became.is : { notOpenedAgain: why };
  return { about: 'tab', is: 'window stood still', address, became: now };
}

function questionOf({ kind, says, answer, by }: AskedFact, typed: string): Question {
  if (kind === 'beforeunload') return { kind: 'leave', answer: answer === 'yes' ? 'left' : 'stayed' };
  if (kind === 'unknown') return { kind };
  if (kind === 'alert') return { kind, says };
  const no = by === 'other' ? 'closed by the browser' : 'cancel';
  if (kind === 'confirm') return { kind, says, answer: answer === 'yes' ? 'ok' : no };
  return { kind, says, answer: answer === 'yes' ? { typed } : no };
}
