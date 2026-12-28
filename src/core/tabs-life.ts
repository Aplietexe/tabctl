// How a tab is connected, let go of, closed and lost.
import { SECOND, type TabId, type Time } from './names.ts';
import { concluded, factOf } from './tabs-questions.ts';
import { change, connect, jobOf, refuse, type Turn } from './tabs-turn.ts';
import { blank, comeBack, tellAtEnd } from './tabs-use.ts';
import type { AskedFact, Event, Gone, PageAddress, Purpose, Refusal, Tab } from './tabs.ts';

const RESTING: Pick<Tab, 'link' | 'meanwhile'> = { link: { is: 'resting' }, meanwhile: undefined };

export function connected(turn: Turn, event: Event<'connected'>): void {
  const { tab: id, attempt } = event;
  const tab = turn.open.get(id);
  if (tab?.link.is !== 'connecting' || tab.link.attempt !== attempt) return;
  // It was there for a moment, so it is not a window that stands still.
  if (tab.link.again) {
    went(turn, id, event);
    return connect(turn, id, { since: tab.link.since });
  }
  change(turn, id, { link: { is: 'ready' } });

  if (tab.user.is !== 'tabctl') return went(turn, id, event);
  const purpose = tab.user.for;
  if (purpose.is !== 'new') return void turn.orders.push({ do: 'go', tab: id, address: tab.address });
  const job = turn.making.get(purpose.ask);
  if (job === undefined) return discard(turn, id);
  turn.making.delete(purpose.ask);
  change(turn, id, { user: { is: 'job', job, since: turn.now } });
  turn.orders.push({ do: 'grant', ask: purpose.ask, tab: id });
}

export function notConnected(turn: Turn, { tab: id, attempt, exists, why }: Event<'not connected'>): void {
  const tab = turn.open.get(id);
  // Closed is closed, whichever order says so.
  if (tab && !exists && isKnown(tab)) return removed(turn, id);
  if (tab?.link.is !== 'connecting' || tab.link.attempt !== attempt) return;
  if (!exists) return neverSeen(turn, id, tab);
  if (tab.link.again) return connect(turn, id, tab.link);
  if (tab.link.window) return stoodStill(turn, id, tab);
  change(turn, id, RESTING);
  refuseUser(turn, id, { is: 'not connected', tab: id, why }, why);
}

/** Of any other we only have a number from a script. There may never have been such a tab. */
const isKnown = (tab: Tab): boolean => tab.of === 'agents' || tab.address !== '' || tab.secret;

function neverSeen(turn: Turn, id: TabId, tab: Tab): void {
  turn.open.delete(id);
  for (const { ask } of tab.waiting) refuse(turn, ask, { is: 'no such tab', tab: id });
  // If it asked something, it may be a window that is yet to be announced.
  const untold = leftOf(id, tab);
  if (untold.length) turn.early.set(id, { untold, since: turn.now, removedAt: turn.now });
}

const leftOf = (id: TabId, { question, untold }: Tab): readonly AskedFact[] =>
  question && !question.told ? [...untold, factOf(id, question, 'unknown')] : untold;

/** No reply. Whatever the browser is still doing about it, it can stop. */
export function giveUp(turn: Turn, id: TabId): void {
  refuseUser(turn, id, { is: 'silent', tab: id }, 'it did not answer');
  startLettingGo(turn, id);
}

/** Nothing was heard of a window that a page opened. It is opened again, where that is possible: of a secret one only the
 *  site is known. */
export function stoodStill(turn: Turn, id: TabId, tab: Tab): void {
  const { of, user, address, link, secret } = tab;
  const job = user.is === 'job' ? user.job : undefined;
  const again = of === 'agents' && job !== undefined && !secret && /^https?:/.test(address);
  if (of === 'agents') {
    if (link.is === 'connecting') change(turn, id, { link: { ...link, window: undefined } });
    close(turn, id, 'script');
  } else {
    if (job !== undefined) tellAtEnd(turn, id, tab, job);
    change(turn, id, { user: { is: 'nobody', since: turn.now } });
    startLettingGo(turn, id);
  }
  if (again) turn.orders.push({ do: 'create', for: { is: 'window', job, address } });
  else if (job !== undefined) {
    const became = { is: of === 'agents' ? 'closed' : 'left' } as const;
    turn.orders.push({ do: 'tell', job, fact: { is: 'stood still', address, became } });
  }
}

export function startLettingGo(turn: Turn, id: TabId): void {
  change(turn, id, { link: { is: 'letting go', since: turn.now } });
  turn.orders.push({ do: 'let go', tab: id });
}

/** There is no connection for whoever is waiting for it. */
function refuseUser(turn: Turn, id: TabId, refusal: Refusal, why: string): void {
  const tab = turn.open.get(id);
  if (!tab) return;
  if (tab.user.is === 'tabctl') {
    discard(turn, id);
    return failed(turn, tab.user.for, why);
  }
  const job = jobOf(tab);
  const waiting = tab.waiting.filter((one) => {
    if (one.lost || one.job !== job) return true;
    refuse(turn, one.ask, refusal);
    return false;
  });
  change(turn, id, { waiting });
  if (tab.user.is === 'promised') change(turn, id, { user: { is: 'nobody', since: turn.now } });
}

export function letGo(turn: Turn, id: TabId): void {
  const tab = turn.open.get(id);
  // It answered after we had stopped waiting for it, and somebody uses the tab again.
  if (tab?.link.is !== 'letting go') return cut(turn, id);
  change(turn, id, { ...RESTING, ...concluded(id, tab, 'unknown') });
}

/** The browser ended the connection, as Chrome does when another extension puts its box into the page. */
export function cut(turn: Turn, id: TabId): void {
  const tab = turn.open.get(id);
  if (!tab) return;
  change(turn, id, concluded(id, tab, 'unknown'));
  if (tab.link.is === 'connecting') change(turn, id, { link: { ...tab.link, again: true } });
  if (tab.link.is !== 'ready') return;
  change(turn, id, RESTING);
  if (tab.closing) return;
  if (tab.user.is !== 'nobody' || tab.listened) connect(turn, id);
  // This can be old news, about a connection before the present one.
  else startLettingGo(turn, id);
}

export function scriptCloses(turn: Turn, id: TabId): void {
  if (turn.gone.has(id) || turn.open.get(id)?.closing) return;
  close(turn, id, 'script');
}

export function close(turn: Turn, id: TabId, by: 'idle' | 'script'): void {
  change(turn, id, { closing: { by, since: turn.now } });
  turn.orders.push({ do: 'close', tab: id });
}

export function notClosed(turn: Turn, id: TabId): void {
  const tab = turn.open.get(id);
  if (!tab?.closing) return;
  const unused = tab.user.is === 'nobody' ? ({ is: 'nobody', since: turn.now } as const) : tab.user;
  const still = { ...tab, closing: undefined, user: unused };
  turn.open.set(id, still);
  // If the connection was cut meanwhile, its script needs it again.
  if (tab.user.is !== 'nobody' && tab.link.is === 'resting') connect(turn, id);
}

/** From the first tab that a browser closes to its end. */
const QUITTING = 30 * SECOND;

export const CLOSED = 'it was closed while it was being opened';

export function removed(turn: Turn, id: TabId, at = turn.now): void {
  const tab = turn.open.get(id);
  if (!tab || !isKnown(tab)) {
    if (tab) neverSeen(turn, id, tab);
    const early = turn.early.get(id) ?? { untold: [], since: turn.now };
    if (!turn.gone.has(id)) turn.early.set(id, { ...early, ...concluded(id, early), removedAt: early.removedAt ?? at });
    return;
  }
  const { untold } = concluded(id, tab);
  if (tab.user.is === 'job') for (const fact of untold) turn.orders.push({ do: 'tell', job: tab.user.job, fact });
  turn.open.delete(id);
  // Without a script it may be a window that is yet to be announced, as somebody's.
  const left = tab.user.is === 'nobody' ? leftOf(id, tab) : [];
  const gone = { ...goneFrom(at, tab), ...(left.length ? { untold: left } : {}) };
  turn.gone.set(id, gone);
  if (tab.user.is === 'tabctl') failed(turn, tab.user.for, CLOSED);
  for (const one of tab.waiting) comeBack(turn, one, id, gone);
}

function goneFrom(at: Time, { of, address, pageKey, closing, idle, secret, user }: Tab): Gone {
  const job = user.is === 'job' ? user.job : undefined;
  const how: Gone['how'] =
    closing?.by === 'idle'
      ? { is: 'lost', because: 'idle', idle, next: { is: 'none' } }
      : closing
        ? { is: 'closed', by: 'script' }
        : { is: 'closed', by: 'person', idle };
  return { of, address, pageKey, at, job, secret, how };
}

/** What outlives a tab that the browser closes because it quits. A script can say it a moment later. */
export function changeKept(turn: Turn, id: TabId, to: Partial<Pick<Tab, 'idle' | 'secret'>>): void {
  change(turn, id, to);
  const gone = turn.gone.get(id);
  if (!gone) return;
  const { how, secret } = gone;
  const kept = how.idle !== undefined && to.idle !== undefined ? { ...how, idle: to.idle } : how;
  turn.gone.set(id, { ...gone, secret: to.secret ?? secret, how: kept });
}

/** Also one of the person's that no script has used since this program began. */
export function markedSecret(turn: Turn, id: TabId): void {
  const user = { is: 'nobody', since: turn.now } as const;
  if (!turn.open.has(id) && !turn.gone.has(id)) turn.open.set(id, { ...blank, of: 'person', address: '', user });
  changeKept(turn, id, { secret: true });
}

/** A browser that quits closes its tabs first. Those that the person seems to have closed just now are part of that. */
export function browserEnded(turn: Turn): void {
  for (const [id, { of, address, pageKey, secret, at, how }] of turn.gone) {
    if (of !== 'agents' || how.is !== 'closed' || how.idle === undefined || turn.now - at >= QUITTING) continue;
    turn.gone.delete(id);
    // As it is when the browser is killed: `start` finds out what became of it.
    turn.open.set(id, { ...blank, of, address, pageKey, secret, idle: how.idle, user: { is: 'nobody', since: at } });
  }
}

export function went(turn: Turn, id: TabId, { address, pageKey }: PageAddress): void {
  const tab = turn.open.get(id);
  const early = turn.early.get(id);
  if (!tab && early) turn.early.set(id, { ...early, address, pageKey });
  // On its way out, a tab passes through a blank page.
  if (!tab || tab.closing || tab.user.is === 'tabctl') return;
  if (tab.of === 'agents' || tab.user.is === 'job') change(turn, id, { address, pageKey });
  else if (tab.link.is !== 'resting') change(turn, id, { meanwhile: address, pageKey });
}

/** The page that tabctl opened again is there, or `trouble` says why it did not open. */
export function arrived(turn: Turn, { tab: id, trouble }: Event<'arrived'>): void {
  const tab = turn.open.get(id);
  if (tab?.user.is !== 'tabctl') return;
  const what = trouble === undefined ? {} : { trouble };
  const purpose = tab.user.for;
  change(turn, id, { user: { is: 'nobody', since: turn.now } });
  if (purpose.is === 'window') {
    const { job, address } = purpose;
    if (turn.jobs.has(job)) {
      change(turn, id, { user: { is: 'job', job, since: turn.now } });
      const became = { is: 'opened again', now: id, ...what } as const;
      turn.orders.push({ do: 'tell', job, fact: { is: 'stood still', address, became } });
    }
  } else if (purpose.is === 'lost') {
    const gone = turn.gone.get(purpose.tab);
    if (gone?.how.is === 'lost' && gone.how.next.is === 'opening') {
      const { askers, copy } = gone.how.next;
      const next = { is: 'opened', tab: id, by: copy ? 'browser' : 'tabctl', ...what } as const;
      turn.gone.set(purpose.tab, { ...gone, how: { ...gone.how, next } });
      for (const asker of askers) refuse(turn, asker.ask, { ...asker.lost, is: 'reopened', now: id, ...what });
    }
  }
}

/** Whoever wanted it is over. */
export function discard(turn: Turn, id: TabId): void {
  change(turn, id, { user: { is: 'nobody', since: turn.now } });
  close(turn, id, 'script');
}

/** There is no tab for what one was to be made for. */
export function failed(turn: Turn, purpose: Purpose, why: string): void {
  if (purpose.is === 'new') {
    if (turn.making.delete(purpose.ask)) refuse(turn, purpose.ask, { is: 'no new tab', why });
    return;
  }
  if (purpose.is === 'window') {
    const { job, address } = purpose;
    if (turn.jobs.has(job))
      turn.orders.push({ do: 'tell', job, fact: { is: 'stood still', address, became: { is: 'closed', why } } });
    return;
  }
  const gone = turn.gone.get(purpose.tab);
  if (gone?.how.is !== 'lost' || gone.how.next.is !== 'opening') return;
  const { askers } = gone.how.next;
  // The next one who asks tries again.
  turn.gone.set(purpose.tab, { ...gone, how: { ...gone.how, next: { is: 'none' } } });
  for (const asker of askers) refuse(turn, asker.ask, { ...asker.lost, is: 'not reopened', why });
}
