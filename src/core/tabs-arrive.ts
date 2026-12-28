// How tabs come to be known: made for a script, opened by a page, or brought back by the browser after a restart.
import { type JobId, MINUTE, SECOND, type TabId } from './names.ts';
import { CLOSED, discard, failed, removed } from './tabs-life.ts';
import { asSecret, BLANK, restoredAddress, siteOf } from './tabs-secret.ts';
import { change, connect, type Turn } from './tabs-turn.ts';
import { blank, UNUSED } from './tabs-use.ts';
import type { Event, Gone, Next, Owner, Purpose, Tab } from './tabs.ts';

/** The browser brings its tabs back some seconds after a restart. */
const COMING_BACK = 2 * MINUTE;
/** A tab that nobody needs is not closed at once: it could be a window that an agent's page just opened, and then that is
 *  about to be announced. */
const LEFTOVER = 10 * SECOND;

/**
 * There is a tab with this number now. Did the name mean another one before? A browser that is killed right after its
 * start has not saved how far it had counted, and the next one gives the same numbers.
 */
function meantAnother(turn: Turn, id: TabId): boolean {
  const gone = turn.gone.get(id);
  if (!gone?.before) return turn.again.has(id);
  // Somebody waits for its page under a new name.
  if (gone.how.is === 'lost' && gone.how.next.is === 'opening') return true;
  turn.gone.delete(id);
  turn.again.set(id, gone);
  return true;
}

export function created(turn: Turn, { for: purpose, tab: id }: Event<'created'>): void {
  if (meantAnother(turn, id)) {
    // We can have one with a number of its own.
    adopt(turn, id, NEW, true);
    return void turn.orders.push({ do: 'create', for: purpose });
  }
  if (turn.gone.has(id)) return failed(turn, purpose, CLOSED);
  const tab = made(turn, purpose);
  add(turn, id, { ...blank, of: 'agents', address: BLANK, user: { is: 'tabctl', for: purpose }, ...tab });
  if (!tab && turn.open.has(id)) discard(turn, id);
}

/** What the tab has from what it was made for, if anybody still wants that. */
function made(turn: Turn, purpose: Purpose): Partial<Tab> | undefined {
  if (purpose.is === 'new') return turn.making.has(purpose.ask) ? {} : undefined;
  if (purpose.is === 'window') return turn.jobs.has(purpose.job) ? { address: purpose.address } : undefined;
  const gone = turn.gone.get(purpose.tab);
  if (gone?.how.is !== 'lost' || gone.how.next.is !== 'opening') return undefined;
  return { address: gone.address, idle: gone.how.idle, secret: gone.how.secret };
}

export function notCreated(turn: Turn, { for: purpose, why }: Event<'not created'>): void {
  failed(turn, purpose, why);
}

/** From here on the tab is known. What was heard of it before is not lost, not even that it is closed already. */
function add(turn: Turn, id: TabId, tab: Tab, isPopup = false): void {
  const early = turn.early.get(id);
  turn.early.delete(id);
  // A script can have asked for it by its number already.
  const asked = turn.open.get(id);
  const where = early?.address ?? tab.address;
  const address = tab.secret && isPopup ? siteOf(where) : where;
  const question = early?.question ?? asked?.question;
  const untold = [...(early?.untold ?? []), ...(asked?.untold ?? [])];
  const { waiting = [] } = asked ?? {};
  const known = { ...tab, address, question, untold, waiting };
  turn.open.set(id, known);
  if (early?.removed) return removed(turn, id);
  connect(turn, id, isPopup ? { window: windowOf(known) } : {});
  for (const [other, { opener, address: at }] of turn.early)
    if (opener === id) popup(turn, { on: 'popup', tab: other, opener, address: at ?? '' });
}

const windowOf = ({ question, untold }: Tab) => (question || untold.length ? 'heard' : 'silent');

/** A page opened it. It belongs to the script that has that page, and it is the agents' only if that page is. */
export function popup(turn: Turn, event: Event<'popup'>): void {
  const { tab: id, opener } = event;
  meantAnother(turn, id);
  const from = turn.open.get(opener) ?? turn.gone.get(opener);
  // What a page marked secret opens can show the same, and its address can hold it.
  const secret = from?.secret === true;
  const address = secret ? siteOf(event.address) : event.address;
  const gone = turn.gone.get(id);
  if (!from) {
    if (gone) return;
    // Its opener may itself be a window that has not been announced yet.
    const early = turn.early.get(id) ?? { untold: [], since: turn.now, removed: false };
    return void turn.early.set(id, { ...early, opener, address: early.address ?? address });
  }
  // Not of a script that is only next in line: what the page does until then is not its doing.
  const last = 'how' in from ? from.job : from.user.is === 'job' ? from.user.job : undefined;
  const job = last !== undefined && turn.jobs.has(last) ? last : undefined;
  if (gone) return announcedLate(turn, id, gone, { of: from.of, job, secret });
  const since = turn.now;
  const user = job === undefined ? ({ is: 'nobody', since } as const) : ({ is: 'job', job, since } as const);
  const seen = turn.open.get(id);
  const known = seen && secret ? asSecret({ ...seen, address: seen.address || address }) : seen;
  if (known) turn.open.set(id, known);
  const mine = { ...blank, of: from.of, address, user, secret };
  // The person's own business, but for the mark.
  if (from.of === 'person' && job === undefined) return secret && !known ? void turn.open.set(id, mine) : undefined;
  if (!known) return add(turn, id, mine, true);
  change(turn, id, { address: whereItIs(known) || address, meanwhile: undefined });
  if (from.of === 'agents') change(turn, id, { of: 'agents' });
  // Somebody came to it by its number, and that takes a connection: it does not stand still.
  if (known.user.is === 'job' || known.user.is === 'tabctl') return;
  change(turn, id, { user });
  const { link } = known;
  // A script asked for it by its number, so mostly it has answered before. It is not one that says nothing.
  if (link.is === 'connecting') change(turn, id, { link: { ...link, since, window: 'heard' } });
  else if (link.is !== 'ready') connect(turn, id, { window: 'heard' });
}

/** Closed already. But what it asked is still to be told, and whose it was matters for the windows that it opened. */
function announcedLate(
  turn: Turn,
  id: TabId,
  { untold = [], ...gone }: Gone,
  { of, job, secret }: { readonly of: Owner; readonly job: JobId | undefined; readonly secret: boolean },
): void {
  if (job !== undefined && !secret) for (const fact of untold) turn.orders.push({ do: 'tell', job, fact });
  const mine = { ...gone, ...(of === 'agents' ? { of } : {}), job: gone.job ?? job };
  turn.gone.set(id, { ...mine, secret: secret || gone.secret === true });
}

/** A tab in the agents' window with the address of one that was lost in this restart is that one, under a new number. */
export function appeared(turn: Turn, { tab: id, address, agents }: Event<'appeared'>): void {
  meantAnother(turn, id);
  if (!agents || turn.open.get(id)?.of === 'agents' || turn.gone.has(id) || turn.early.has(id)) return;
  // Every new tab is empty at first. We may hear in a moment what this one was made for, and otherwise nobody needs it.
  if (address === BLANK) return adopt(turn, id, NEW, true);
  // A popup of a secret page can have just its site on file. Prefer an exact match and keep only what was saved.
  const site = siteOf(address);
  const found = lostJustNow(turn, id, address) ?? (site && lostJustNow(turn, id, site, true));
  if (!found) return;
  const { tab: old, gone, how } = found;
  // Several pages can fit one saved site. Keep the others private too, without changing where the old name leads.
  if (hasCopy(how.next)) return adopt(turn, id, { address: site, idle: UNUSED, secret: true }, false);
  // Reopening just the site does not replace a page that the browser brought back at a different address.
  const copy = how.next.is !== 'none' && gone.address === address;
  adopt(turn, id, { address: gone.address, idle: how.idle, secret: how.secret }, copy);
  // One copy for each: the next tab like it is something else.
  const next = theCopyCame(how.next, id);
  (turn.again.has(old) ? turn.again : turn.gone).set(old, { ...gone, how: { ...how, next } });
}
const NEW = { address: BLANK, idle: UNUSED, secret: false } as const;
const hasCopy = (next: Next): boolean =>
  next.is === 'opened' ? next.by === 'browser' : next.is === 'opening' && next.copy === true;
function theCopyCame(next: Next, tab: TabId): Next {
  if (next.is === 'none') return { is: 'opened', tab, by: 'browser' };
  return next.is === 'opening' ? { ...next, copy: true } : { ...next, by: 'browser' };
}

/** `leftover`: it looks as if it had gone unused for almost as long as it may. If a script takes it after all, it stays. */
function adopt(turn: Turn, id: TabId, its: Pick<Tab, 'address' | 'idle' | 'secret'>, leftover: boolean): void {
  const idle = leftover && its.idle === 'never' ? UNUSED : its.idle;
  const since = leftover && idle !== 'never' ? turn.now + LEFTOVER - idle : turn.now;
  // A script can have it already, by the number that the person or `tabs()` gave.
  const had = turn.open.get(id);
  const secret = had?.secret || its.secret;
  const address = restoredAddress({ ...its, secret }, had && whereItIs(had));
  const user = { is: 'nobody', since } as const;
  turn.open.set(id, { ...blank, user, ...had, of: 'agents', address, meanwhile: undefined, idle, secret });
}

/** Of a tab that turns out to be ours to know about. */
const whereItIs = ({ address, meanwhile }: Tab) => meanwhile ?? address;

/** A restart while the browser is still restoring tabs can bring back both the original and the one we opened. */
function stillComing(turn: Turn, gone: Gone, next: Next): boolean {
  if (turn.now < gone.at + COMING_BACK) return true;
  if (next.is !== 'opened' || next.by !== 'tabctl') return false;
  const other = turn.again.get(next.tab) ?? turn.gone.get(next.tab);
  return (
    other?.how.is === 'lost' &&
    other.how.because === 'restart' &&
    other.address === gone.address &&
    other.at < gone.at + COMING_BACK &&
    turn.now < other.at + COMING_BACK
  );
}

/** The last restart first: two can come within minutes. And of those the one that had this number, if there is one. */
function lostJustNow(turn: Turn, id: TabId, address: string, secretOnly = false) {
  const lost = [...turn.gone, ...turn.again]
    .flatMap(([tab, gone]) =>
      gone.how.is === 'lost' && gone.how.because === 'restart' ? [{ tab, gone, how: gone.how }] : [],
    )
    .filter(
      ({ gone, how }) => gone.address === address && (!secretOnly || how.secret) && stillComing(turn, gone, how.next),
    )
    .toSorted((a, b) => b.gone.at - a.gone.at || +(b.tab === id) - +(a.tab === id) || a.tab - b.tab);
  return (
    lost.find(({ how }) => how.next.is === 'none') ??
    lost.find(({ how }) => !hasCopy(how.next)) ??
    (secretOnly ? lost[0] : undefined)
  );
}
