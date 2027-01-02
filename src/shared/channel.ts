// The one channel between the extension and the program. Everything the program knows about the browser comes through here,
// and tests can hold, drop or cut any message on it (test/harness/gate.ts).
//
// Requests go to the extension and each gets one reply. Events come from the extension, numbered without gaps.
// Messages to the extension above 1 MB do not arrive, so long ones go in parts.
import type { TabId } from './names.ts';

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export type JsonObject = { readonly [key: string]: Json };

export interface Hello {
  readonly profile: string;
  readonly userAgent: string;
  readonly extension: string;
  readonly version: string;
  readonly front: boolean;
}

export interface BrowserTab {
  readonly id: TabId;
  readonly windowId: number;
  readonly url: string;
  readonly title: string;
  readonly active: boolean;
  readonly complete: boolean;
  readonly asleep: boolean;
  readonly agents: boolean;
}

export type Does = 'nothing' | 'reads' | 'acts';
export type EarlyPermission = 'clipboard' | 'media';

export interface Ops {
  hello: { give: object; get: Hello };
  /**
   * Comes before anything about tabs and windows. `same`: this is still the browser that the last program was in. Only then
   * does the number that a window had before still mean that window. `isFrontKept`: a helper outside keeps the person's
   * window in front, and the extension only says what agents opened.
   */
  begin: { give: { readonly same: boolean; readonly isFrontKept: boolean }; get: null };
  tabs: { give: object; get: readonly BrowserTab[] };
  /** A new blank tab in the agents' window, complete and never unloaded by the browser. */
  create: { give: object; get: { readonly tab: TabId } };
  close: { give: { readonly tab: TabId }; get: null };
  /**
   * Connect the debugger. Safe to repeat. `agents`: the tab is the agents' own, so pages it opens are connected by the
   * extension itself the moment they appear, before the program has heard of them.
   *
   * `does`: of a tab of the person. Without it a script `reads` there. `mark`: stands in what our own code in the page
   * gives the browser (src/page/own-world/pickers.ts), so that the extension lets it pass. No page knows it.
   */
  attach: {
    give: {
      readonly tab: TabId;
      readonly agents: boolean;
      readonly does?: Does;
      readonly mark?: string;
    };
    get: { readonly target: string };
  };
  detach: { give: { readonly tab: TabId }; get: null };
  /** The reply comes after any events already on their way from the extension. */
  sync: { give: object; get: null };
  earlyPermissions: { give: { readonly tab: TabId }; get: readonly EarlyPermission[] };
  /** The page is ready for a click or a key. Both can bring the window in front, so all that prevents that is said before. */
  ready: { give: { readonly tab: TabId }; get: null };
  /** Somebody outside of the browser sees where the person is, or does not see that any more. */
  persons: { give: { readonly seen: SeenPerson | null }; get: null };
  /**
   * All that the extension knows of reasons for a window to come in front is told before the reply. `window`: the browser
   * wants this one in front, and that is not explained yet. The reply is about that one.
   */
  reasons: { give: { readonly window: number | null }; get: LastInput | null };
  cdp: {
    give: {
      readonly tab: TabId;
      readonly session?: string;
      readonly method: string;
      readonly params: JsonObject;
      readonly heardThrough?: number;
    };
    get: JsonObject;
  };
  api: { give: { readonly name: string; readonly args: readonly Json[] }; get: Json };
  /**
   * Whether a frame of the page has parts that it closed. Those that can share a thread with one of the address `near` are
   * waited for, and the others only so long.
   */
  closedParts: { give: { readonly tab: TabId; readonly near: string; readonly othersMs: number }; get: boolean };
  reload: { give: object; get: null };
}
export type Op = keyof Ops;

/** How a server's answer began. A header that was not there is empty. */
export type Answer = { readonly status: number; readonly disposition: string; readonly type: string };

/** The extension does not see all windows, such as those of a private session. */
export interface SeenWindow {
  readonly window: number;
  /** What stands on it: the title of the tab in front. */
  readonly title: string;
  /** Agents use the tab in front there, or only others. */
  readonly use: 'front' | 'behind' | null;
  /** The new tabs of agents open there. */
  readonly isOurs: boolean;
  /** When the browser last said that this is the last one in front. The highest number is the latest, and 0 is never. */
  readonly lastAt: number;
  /** Since then it has said so of no other one, also not of one that the extension does not see. */
  readonly isLast: boolean;
  /** When an agent was about to do something there while the browser knew that the page lacks the keyboard. As `lastAt`. */
  readonly doubtedAt: number;
  /** A page that agents use asks there whether it may be left, and nobody has answered yet. */
  readonly isAsking: boolean;
}
/** What somebody outside of the browser says of the person. */
export interface SeenPerson {
  /** The windows in which they were since then, the latest first, and null where nobody can tell which one it was. */
  readonly windows: readonly (number | null)[];
  /** Theirs on the desktop that is shown. */
  readonly here: readonly number[];
  /** Because of agents the browser can take these for used later than they were. */
  readonly led: readonly number[];
}
/** Because of whom the browser made this window, or wants it in front. */
export interface Reason {
  readonly window: number;
  /** What a page of an agent does is the agents'. */
  readonly of: 'agents' | 'person';
  readonly at: number;
  /** In that page. So it can have been the person after all. */
  readonly last: LastInput | null;
}
export type What =
  /**
   * There is a new window. Of some of the person's nothing is said. `isPopup`: it has only one tab, whatever happens.
   * `isOurs`: the new tabs of agents open there, so it does not want to be in front.
   */
  | { readonly on: 'newWindow'; readonly isPopup: boolean; readonly isOurs: boolean }
  /** The browser wants the window in front, once. Of much that the person does nothing is said, and of some that agents do. */
  | { readonly on: 'caused' };
export type Cause = What & Reason;
/** A page can open a window or bring one up only if somebody pressed something just before, there or in one that it knows. */
export interface LastInput {
  /** When an agent last did in one of these pages, if that was so lately that something can come of it. */
  readonly since: number | null;
  /** One of them was in front in each of these windows until then, or still is. So the person can have pressed there. */
  readonly seenIn: readonly { readonly window: number; readonly until: number | null }[];
}

export type BrowserEvent =
  | {
      readonly on: 'cdp';
      readonly tab: TabId;
      readonly session?: string;
      readonly method: string;
      readonly params: JsonObject;
    }
  | { readonly on: 'detached'; readonly tab: TabId; readonly why: string }
  /**
   * Told before anything else about this window but `appeared`. `attached`: the extension has already connected it. If
   * not, the browser was faster: the window can be refused its page, and be gone, before that.
   */
  | {
      readonly on: 'popup';
      readonly tab: TabId;
      readonly opener: TabId;
      readonly url: string;
      readonly attached: boolean;
    }
  | { readonly on: 'appeared'; readonly tab: TabId; readonly url: string; readonly agents: boolean }
  | { readonly on: 'removed'; readonly tab: TabId }
  | { readonly on: 'address'; readonly tab: TabId; readonly url: string }
  | { readonly on: 'password'; readonly tab: TabId; readonly text: string }
  /** What tabctl's own part in the page says. A page can forge it: treat it as text from the page. */
  | { readonly on: 'page'; readonly tab: TabId; readonly says: string }
  | {
      readonly on: 'toApp';
      readonly tab: TabId;
      readonly url: string;
      readonly back?: boolean;
      readonly possiblePrompt?: true;
    }
  /** The page asks for what only the person can give. `refused`: it was told no, as by Cancel. Else it waits. */
  | { readonly on: 'asks'; readonly tab: TabId; readonly what: string; readonly refused: boolean }
  /**
   * A server wants a name and a password. The page was told that nobody gives them. `proxy`: it is that one that asks, and
   * nobody has answered yet: another extension may, or the person.
   */
  | { readonly on: 'asksPassword'; readonly tab: TabId; readonly url: string; readonly proxy: string | null }
  /**
   * All of an answer came to this tab a moment ago, or the request ended without one. The debugger says so only once the
   * page has read the answer, and some pages never do. `at`: when the request began.
   */
  | { readonly on: 'came'; readonly tab: TabId; readonly method: string; readonly url: string; readonly at: number }
  | { readonly on: 'front' }
  /** All windows that the extension sees, and where agents use tabs there. */
  | { readonly on: 'uses'; readonly windows: readonly SeenWindow[] }
  | Cause
  /** The browser did not show what the tab went to. `answer`: what the server had said before, if it did. */
  | {
      readonly on: 'refused';
      readonly tab: TabId;
      readonly url: string;
      readonly error: string;
      readonly answer?: Answer;
    }
  /** `created`: it has just begun. Otherwise something about it changed, and that may be told late. */
  | { readonly on: 'download'; readonly item: JsonObject; readonly created: boolean };

export type ToProgram =
  | { readonly reply: number; readonly result: Json }
  | { readonly reply: number; readonly error: string }
  | { readonly event: number; readonly is: BrowserEvent }
  | { readonly ping: number };

export type ToExtension =
  | { readonly id: number; readonly op: Op; readonly give: JsonObject }
  | { readonly pong: number }
  | { readonly part: number; readonly of: number; readonly long: number; readonly text: string };
