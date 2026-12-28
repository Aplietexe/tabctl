// What happens to tabs by itself, and when. All time limits of tabs are here.
import { DAY, MINUTE, SECOND, type TabId, type Time } from './names.ts';
import { close, giveUp, letGo, notClosed, startLettingGo, stoodStill } from './tabs-life.ts';

import { change, jobOf, refuse, type Turn } from './tabs-turn.ts';
import { serve } from './tabs-use.ts';
import type { Early, Tab, Tabs } from './tabs.ts';

/** How long a script waits for a tab that another one has. */
const PATIENCE = 10 * SECOND;
/** After this without use the connection goes, and with it Chrome's "being debugged" bar. */
const LET_GO = MINUTE;
/** Connecting takes milliseconds. Some tabs never answer, such as one that Vivaldi put to sleep. */
export const CONNECT = 15 * SECOND;
/** A window that a page opened and that says nothing, mostly because it asked something before we were there. Shorter
 *  than the 10 s that a click has: the page that opened it may stand still too. */
export const SILENT = 5 * SECOND;
/** For the browser to let go or to close. If it says nothing, we go on. */
const PROMPT = 10 * SECOND;
/** An agent may come back after a weekend. */
const REMEMBERED = 7 * DAY;
/** From the first word of a new window to its announcement. */
const EARLY = MINUTE;

const forgetAt = ({ since, removedAt, address, opener, question, untold }: Early): Time =>
  removedAt !== undefined && address === undefined && opener === undefined && !question && !untold.length
    ? removedAt + REMEMBERED
    : since + EARLY;

interface Plan {
  readonly at: Time;
  readonly act: (turn: Turn) => void;
}

function* plansOf(id: TabId, tab: Tab, scripts: boolean): Generator<Plan> {
  const { user, link, closing } = tab;
  const job = jobOf(tab);
  for (const { ask, job: other, since, lost } of tab.waiting)
    if (!lost && (user.is === 'job' || user.is === 'promised'))
      if (other !== job)
        yield {
          at: since + PATIENCE,
          act: (turn) => {
            change(turn, id, { waiting: tab.waiting.filter((one) => one.ask !== ask) });
            refuse(turn, ask, { is: 'in use', tab: id, by: user.job, since: user.since });
          },
        };
  if (link.is === 'connecting')
    yield {
      at: link.since + (link.window === 'silent' ? SILENT : CONNECT),
      act: (turn) => (link.window ? stoodStill(turn, id, tab) : giveUp(turn, id)),
    };
  if (link.is === 'letting go') yield { at: link.since + PROMPT, act: (turn) => letGo(turn, id) };
  if (closing) yield { at: closing.since + PROMPT, act: (turn) => notClosed(turn, id) };
  if (user.is !== 'nobody' || closing) return;

  if (tab.of === 'agents' && tab.idle !== 'never')
    yield { at: user.since + tab.idle, act: (turn) => close(turn, id, 'idle') };
  if (link.is === 'ready' && !tab.listened && !scripts)
    yield { at: user.since + LET_GO, act: (turn) => startLettingGo(turn, id) };
  if (tab.of === 'person' && link.is === 'resting' && !tab.secret)
    yield { at: user.since + DAY, act: (turn) => void turn.open.delete(id) };
}

/** Do everything that is due. */
export function sweep(turn: Turn): void {
  for (const id of turn.open.keys())
    for (let plan = due(turn, id); plan; plan = due(turn, id)) {
      plan.act(turn);
      serve(turn, id);
    }
  for (const names of [turn.gone, turn.again])
    for (const [id, { at }] of names) if (at + REMEMBERED <= turn.now) names.delete(id);
  for (const [id, early] of turn.early) {
    if (forgetAt(early) > turn.now) continue;
    const { removedAt } = early;
    if (removedAt === undefined || removedAt + REMEMBERED <= turn.now) turn.early.delete(id);
    else turn.early.set(id, { since: removedAt, removedAt, untold: [] });
  }
}

function due(turn: Turn, id: TabId): Plan | undefined {
  const tab = turn.open.get(id);
  return tab && plansOf(id, tab, turn.jobs.size > 0).find(({ at }) => at <= turn.now);
}

export function wakeAt({ open, gone, early, jobs }: Pick<Tabs, 'open' | 'gone' | 'early' | 'jobs'>): Time | undefined {
  let first = Infinity;
  for (const [id, tab] of open) for (const { at } of plansOf(id, tab, jobs.size > 0)) first = Math.min(first, at);
  for (const { at } of gone.values()) first = Math.min(first, at + REMEMBERED);
  for (const one of early.values()) first = Math.min(first, forgetAt(one));
  return first === Infinity ? undefined : first;
}
