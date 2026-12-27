// One turn of the tabs: a copy that the rules may change, and the orders so far.
import type { JobId, TabId, Time } from './names.ts';
import type { AskId, Connecting, Early, Gone, Refusal, Tab, TabOrder, Tabs } from './tabs.ts';

export interface Turn {
  readonly now: Time;
  readonly open: Map<TabId, Tab>;
  readonly gone: Map<TabId, Gone>;
  readonly again: Map<TabId, Gone>;
  readonly early: Map<TabId, Early>;
  readonly making: Map<AskId, JobId>;
  readonly jobs: Set<JobId>;
  tries: number;
  readonly orders: TabOrder[];
}

export const begin = (state: Tabs, now: Time): Turn => ({
  now,
  open: new Map(state.open),
  gone: new Map(state.gone),
  again: new Map(state.again),
  early: new Map(state.early),
  making: new Map(state.making),
  jobs: new Set(state.jobs),
  tries: state.tries,
  orders: [],
});

/** Nothing happens if the tab is not there any more. */
export function change(turn: Turn, id: TabId, to: Partial<Tab>): void {
  const tab = turn.open.get(id);
  if (tab) turn.open.set(id, { ...tab, ...to });
}

export const refuse = (turn: Turn, ask: AskId, why: Refusal): void => {
  turn.orders.push({ do: 'refuse', ask, why });
};

/** Whose script has the tab, or gets it as soon as it is connected. */
export const jobOf = (tab: Pick<Tab, 'user'>): JobId | undefined =>
  tab.user.is === 'job' || tab.user.is === 'promised' ? tab.user.job : undefined;

export function connect(turn: Turn, id: TabId, as: Partial<Pick<Connecting, 'since' | 'window'>> = {}): void {
  const tab = turn.open.get(id);
  if (!tab) return;
  const { since = turn.now, window } = as;
  const attempt = ++turn.tries;
  change(turn, id, { link: { is: 'connecting', attempt, since, window, again: false } });
  turn.orders.push({ do: 'connect', tab: id, agents: tab.of === 'agents', attempt });
}
