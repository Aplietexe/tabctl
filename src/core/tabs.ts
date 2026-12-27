// What tabctl decides about tabs. Events and the time go in, a new state and orders come out.
//
// The shell carries out each order and feeds back what came of it as an event. Several orders are usually on their way
// when the next event arrives, so an event may be about a tab that has changed since, or about one never heard of.
// An event about something that is over changes nothing.
import type { JobId, TabId, Time } from './names.ts';
import { appeared, created, notCreated, popup } from './tabs-arrive.ts';
import {
  arrived,
  browserEnded,
  changeKept,
  connected,
  cut,
  letGo,
  markedSecret,
  notClosed,
  notConnected,
  removed,
  scriptCloses,
  went,
} from './tabs-life.ts';
import { sweep, wakeAt } from './tabs-time.ts';
import { asked, questionClosed, scriptAnswers, suppressed } from './tabs-questions.ts';
import { needsSaving } from './tabs-saved.ts';
import { begin, change, type Turn } from './tabs-turn.ts';
import { over, serve, wanted, wantedNew } from './tabs-use.ts';

export type Owner = 'agents' | 'person';
/** How long an agents' tab may go unused before it is closed. */
export type Idle = number | 'never';
/** The shell's number for one request of a script. Each is granted or refused exactly once. */
export type AskId = number & { readonly __ask: never };

export type Kind = 'alert' | 'confirm' | 'prompt' | 'beforeunload';
/** What became of a question of a page. `says` is text from the page. */
export interface AskedFact {
  readonly is: 'asked';
  readonly tab: TabId;
  /** `unknown`: it was over before tabctl was there. */
  readonly kind: Kind | 'unknown';
  readonly says: string;
  /** For "Leave?", yes is leaving. */
  readonly answer: 'yes' | 'no' | 'unknown';
  /** `other`: the person, or the browser by itself. */
  readonly by: 'script' | 'tabctl' | 'other';
}
/** A window that a page opened stood still before tabctl reached it, mostly at a question. */
export interface StoodStill {
  readonly is: 'stood still';
  readonly address: string;
  readonly became:
    | { readonly is: 'opened again'; readonly now: TabId; readonly trouble?: string }
    | { readonly is: 'closed'; readonly why?: string }
    /** It belongs to the person, as the page that opened it does. */
    | { readonly is: 'left' };
}
export type TabFact = AskedFact | StoodStill;

/** Why a request was refused. `tab` is the name the script used. */
export type Refusal =
  | { readonly is: 'in use'; readonly tab: TabId; readonly by: JobId; readonly since: Time }
  | { readonly is: 'no such tab'; readonly tab: TabId }
  | { readonly is: 'not connected'; readonly tab: TabId; readonly why: string }
  | { readonly is: 'silent'; readonly tab: TabId }
  | { readonly is: 'no new tab'; readonly why: string }
  /** `person` also stands for a page that closed itself: the browser does not say which. */
  | { readonly is: 'closed'; readonly tab: TabId; readonly by: 'script' | 'person'; readonly address: string }
  | ({ readonly is: 'reopened'; readonly now: TabId; readonly trouble?: string } & Lost)
  | ({ readonly is: 'not reopened'; readonly why: string } & Lost)
  /** The browser restarted and gave the number to another tab. `address`: of the one before. From now on it means the new one. */
  | { readonly is: 'number again'; readonly tab: TabId; readonly address: string }
  /** The script that asked is over. */
  | { readonly is: 'over' };
/** The tab that a name stood for, and how it was lost. */
export interface Lost {
  readonly tab: TabId;
  readonly because: 'idle' | 'restart';
  readonly idle: Idle;
  readonly address: string;
}

/** What a new tab is for. The shell gives it back with the result. */
export type Purpose =
  | { readonly is: 'new'; readonly ask: AskId }
  /** The page of a name that an agent came back to. */
  | { readonly is: 'lost'; readonly tab: TabId }
  /** The page of a window that stood still. */
  | { readonly is: 'window'; readonly job: JobId; readonly address: string };

export type TabEvent =
  // Scripts. A stopped script is over at once; its report may still be made.
  | { readonly on: 'began'; readonly job: JobId }
  | { readonly on: 'over'; readonly job: JobId }
  | { readonly on: 'wanted'; readonly ask: AskId; readonly job: JobId; readonly tab: TabId }
  | { readonly on: 'wanted new'; readonly ask: AskId; readonly job: JobId }
  | { readonly on: 'script closes'; readonly tab: TabId }
  | { readonly on: 'script answers'; readonly tab: TabId; readonly yes: boolean; readonly text?: string }
  | { readonly on: 'kept'; readonly tab: TabId; readonly idle: Idle }
  /** Something records in the tab between scripts, or no longer does. */
  | { readonly on: 'listened'; readonly tab: TabId; readonly listened: boolean }
  | { readonly on: 'marked secret'; readonly tab: TabId }
  // What came of an order.
  | { readonly on: 'connected'; readonly tab: TabId; readonly attempt: number; readonly address: string }
  | {
      readonly on: 'not connected';
      readonly tab: TabId;
      readonly attempt: number;
      readonly exists: boolean;
      readonly why: string;
    }
  /** Also when letting go failed: then there was nothing to let go of. */
  | { readonly on: 'let go'; readonly tab: TabId }
  | { readonly on: 'not closed'; readonly tab: TabId }
  | { readonly on: 'created'; readonly for: Purpose; readonly tab: TabId }
  | { readonly on: 'not created'; readonly for: Purpose; readonly why: string }
  /** `trouble`: the page did not open, and why. */
  | { readonly on: 'arrived'; readonly tab: TabId; readonly trouble?: string }
  // The browser.
  | { readonly on: 'removed'; readonly tab: TabId }
  | { readonly on: 'cut'; readonly tab: TabId }
  | { readonly on: 'popup'; readonly tab: TabId; readonly opener: TabId; readonly address: string }
  /** `agents`: in the agents' window. May be told several times. */
  | { readonly on: 'appeared'; readonly tab: TabId; readonly address: string; readonly agents: boolean }
  | { readonly on: 'went'; readonly tab: TabId; readonly address: string }
  /** `heard`: a listener of a script will answer it. */
  | {
      readonly on: 'asked';
      readonly tab: TabId;
      readonly kind: Kind;
      readonly says: string;
      readonly heard: boolean;
    }
  | { readonly on: 'question closed'; readonly tab: TabId; readonly yes: boolean }
  /** The browser closed a question by itself, without showing it. */
  | { readonly on: 'suppressed'; readonly tab: TabId; readonly kind: AskedFact['kind']; readonly says: string }
  /** The connection to it is gone: it quits, or the extension starts anew. */
  | { readonly on: 'browser ended' }
  | { readonly on: 'time' };

export type Event<On extends TabEvent['on']> = Extract<TabEvent, { on: On }>;

export type TabOrder =
  /** `attempt` comes back with the result: one that we had given up on may still answer after the next. */
  | { readonly do: 'connect'; readonly tab: TabId; readonly agents: boolean; readonly attempt: number }
  | { readonly do: 'let go'; readonly tab: TabId }
  | { readonly do: 'close'; readonly tab: TabId }
  | { readonly do: 'create'; readonly for: Purpose }
  /** Open the address in the tab, wait until it can be read, then say `arrived`. */
  | { readonly do: 'go'; readonly tab: TabId; readonly address: string }
  /** For "Leave?", no is staying: then whatever closes the tab or leaves the page has failed. */
  | { readonly do: 'answer'; readonly tab: TabId; readonly yes: boolean; readonly text?: string }
  | { readonly do: 'grant'; readonly ask: AskId; readonly tab: TabId }
  | { readonly do: 'refuse'; readonly ask: AskId; readonly why: Refusal }
  | { readonly do: 'tell'; readonly job: JobId; readonly fact: TabFact }
  /** Write `write(state)` in place of what was there. */
  | { readonly do: 'save' }
  /** Send `time` then. Replaces the last one. */
  | { readonly do: 'wake'; readonly at: Time };

export interface Connecting {
  readonly is: 'connecting';
  readonly attempt: number;
  readonly since: Time;
  /** A page opened it, and this is the first time that we connect it. Has it said anything yet? */
  readonly window?: 'silent' | 'heard' | undefined;
  /** The browser cut it meanwhile, so the reply that is on its way may already be out of date. */
  readonly again: boolean;
}
export type Link =
  | { readonly is: 'resting' }
  | Connecting
  | { readonly is: 'ready' }
  | { readonly is: 'letting go'; readonly since: Time };
export type User =
  | { readonly is: 'nobody'; readonly since: Time }
  /** Next in line, waiting for the connection. Its script has not touched the tab yet. */
  | { readonly is: 'promised'; readonly job: JobId; readonly since: Time }
  | { readonly is: 'job'; readonly job: JobId; readonly since: Time }
  /** tabctl itself, until the tab is what it was made for. */
  | { readonly is: 'tabctl'; readonly for: Purpose };
export interface Question {
  readonly kind: Kind;
  readonly says: string;
  readonly answer:
    | { readonly is: 'open' }
    | { readonly is: 'with a script' }
    | { readonly is: 'sent'; readonly yes: boolean; readonly by: 'script' | 'tabctl' };
  readonly told: boolean;
}
export interface Waiting {
  readonly ask: AskId;
  readonly job: JobId;
  readonly since: Time;
  /** A script that asked under an old name can only be told where it leads. */
  readonly lost?: Lost;
}
/** What pages of a tab asked: the question that is open now, and what no script has been told yet. */
export interface Questions {
  readonly question?: Question | undefined;
  readonly untold: readonly AskedFact[];
}
export interface Tab extends Questions {
  readonly of: Owner;
  /** Of a tab of the person, where a script last had it. Empty if none ever did. */
  readonly address: string;
  /** Where the person has gone by themselves since then. Forgotten with the connection, unless a script gets the tab. */
  readonly meanwhile?: string | undefined;
  readonly link: Link;
  readonly user: User;
  /** First come, first served. Those of the user itself wait for the connection. */
  readonly waiting: readonly Waiting[];
  readonly closing?: { readonly by: 'idle' | 'script'; readonly since: Time } | undefined;
  readonly idle: Idle;
  readonly listened: boolean;
  readonly secret: boolean;
}

interface Asker extends Waiting {
  readonly lost: Lost;
}
export type Next =
  | { readonly is: 'none' }
  /** `copy`: the browser has brought the tab back meanwhile. */
  | { readonly is: 'opening'; readonly askers: readonly Asker[]; readonly copy?: true }
  /** `by` the browser: it brought the tab back itself after a restart. */
  | { readonly is: 'opened'; readonly tab: TabId; readonly by: 'browser' | 'tabctl'; readonly trouble?: string };
/** A name that no longer has a tab. */
export interface Gone {
  readonly of: Owner;
  readonly address: string;
  readonly at: Time;
  /** Whose script had it: windows it opened may be heard of later than its end. */
  readonly job?: JobId | undefined;
  /** Those windows are secret too, if it was. */
  readonly secret?: boolean;
  readonly how:
    /** `was`: what it needs to be this tab again, should the browser be about to quit. */
    | { readonly is: 'closed'; readonly by: 'script' | 'person'; readonly was?: Pick<Tab, 'idle' | 'secret'> }
    | {
        readonly is: 'lost';
        readonly because: 'idle' | 'restart';
        readonly idle: Idle;
        readonly secret: boolean;
        readonly next: Next;
      };
  /** Not on disk: what it asked while no script had it. */
  readonly untold?: readonly AskedFact[];
  /** In a browser that has ended since, so the next one may give its number to another tab. */
  readonly before?: true;
}
/** Heard of before knowing whose it is, as when a new window asks something before it is announced. */
export interface Early extends Questions {
  readonly since: Time;
  readonly address?: string | undefined;
  readonly opener?: TabId | undefined;
  readonly removed: boolean;
}

export interface Tabs {
  readonly open: ReadonlyMap<TabId, Tab>;
  readonly gone: ReadonlyMap<TabId, Gone>;
  /** Names of tabs that are gone, where another tab has the number now. The first script that uses one is told. */
  readonly again: ReadonlyMap<TabId, Gone>;
  readonly early: ReadonlyMap<TabId, Early>;
  /** Requests for a new tab that is not ready yet. */
  readonly making: ReadonlyMap<AskId, JobId>;
  /** Scripts that run. */
  readonly jobs: ReadonlySet<JobId>;
  /** How often it has ordered to connect. */
  readonly tries: number;
  readonly wake?: Time | undefined;
  readonly browser?: BrowserRun | undefined;
}
/** The process of the browser. Its number can belong to another one after it ended. */
export interface BrowserRun {
  readonly pid: number;
  readonly began: Time;
}

export function step(state: Tabs, event: TabEvent, now: Time): readonly [Tabs, readonly TabOrder[]] {
  const turn = begin(state, now);
  // Nothing is due any more for a tab that is gone.
  if (event.on !== 'removed') sweep(turn);
  happened(turn, event);
  if ('tab' in event) serve(turn, event.tab);
  sweep(turn);

  const { orders, now: _, ...rest } = turn;
  const wake = wakeAt(turn);
  // First, so that what follows is on disk if the program ends in the middle.
  if (needsSaving(state, turn)) orders.unshift({ do: 'save' });
  if (wake !== undefined && wake !== state.wake) orders.push({ do: 'wake', at: wake });
  return [{ ...rest, wake, browser: state.browser }, orders];
}

function happened(turn: Turn, event: TabEvent): void {
  switch (event.on) {
    case 'began':
      turn.jobs.add(event.job);
      return;
    case 'over':
      return over(turn, event.job);
    case 'wanted':
      return wanted(turn, event);
    case 'wanted new':
      return wantedNew(turn, event);
    case 'script closes':
      return scriptCloses(turn, event.tab);
    case 'script answers':
      return scriptAnswers(turn, event);
    case 'kept':
      return changeKept(turn, event.tab, { idle: event.idle });
    case 'listened':
      return change(turn, event.tab, { listened: event.listened });
    case 'marked secret':
      return markedSecret(turn, event.tab);
    case 'connected':
      return connected(turn, event);
    case 'not connected':
      return notConnected(turn, event);
    case 'let go':
      return letGo(turn, event.tab);
    case 'not closed':
      return notClosed(turn, event.tab);
    case 'created':
      return created(turn, event);
    case 'not created':
      return notCreated(turn, event);
    case 'arrived':
      return arrived(turn, event);
    case 'removed':
      return removed(turn, event.tab);
    case 'cut':
      return cut(turn, event.tab);
    case 'popup':
      return popup(turn, event);
    case 'appeared':
      return appeared(turn, event);
    case 'went':
      return went(turn, event.tab, event.address);
    case 'asked':
      return asked(turn, event);
    case 'question closed':
      return questionClosed(turn, event.tab, event.yes);
    case 'suppressed':
      return suppressed(turn, event);
    case 'browser ended':
      return browserEnded(turn);
    case 'time':
      return;
  }
}

/** The tabs a script has, for the end of its answer. */
export const tabsOf = (state: Tabs, job: JobId): readonly TabId[] =>
  [...state.open]
    .filter(([, { user, closing }]) => user.is === 'job' && user.job === job && !closing)
    .map(([id]) => id);

/** For `tabs()`: what agents have to do with a tab. */
export function useOf(state: Tabs, id: TabId): { readonly by?: JobId; readonly of: Owner } | undefined {
  const tab = state.open.get(id);
  if (!tab) return undefined;
  return tab.user.is === 'job' || tab.user.is === 'promised' ? { of: tab.of, by: tab.user.job } : { of: tab.of };
}
