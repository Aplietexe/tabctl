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
  readonly vivaldi: boolean;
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

export interface Ops {
  hello: { give: object; get: Hello };
  /**
   * Comes before anything about tabs and windows. `same`: this is still the browser that the last program was in. Only then
   * does the number that a window had before still mean that window.
   */
  begin: { give: { readonly same: boolean }; get: null };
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
      readonly light?: boolean;
      readonly does?: Does;
      readonly mark?: string;
    };
    get: { readonly target: string };
  };
  detach: { give: { readonly tab: TabId }; get: null };
  /** The reply comes after any events already on their way from the extension. */
  sync: { give: object; get: null };
  /**
   * Before a click or a key: comes back when all is set that has to be there when something is clicked in this tab. The
   * input itself then goes out at once. In Vivaldi whatever goes out last has the keyboard, so its order must stay.
   */
  ready: { give: { readonly tab: TabId }; get: null };
  /**
   * `notAfter`: of a key or a text, what `Date.now()` may say when it goes out. By then the pages of other agents could hear
   * it. It is refused after that, with `tooLate`.
   */
  cdp: {
    give: {
      readonly tab: TabId;
      readonly session?: string;
      readonly method: string;
      readonly params: JsonObject;
      readonly notAfter?: number;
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
  /**
   * Would making `count` tabs now bring the browser over the app the person is using? `away`: whether the person is in
   * another app, as the system says. The browser can be wrong about it. Absent where the system is not asked.
   */
  wouldShow: { give: { readonly count: number; readonly away?: boolean }; get: boolean };
  reload: { give: object; get: null };
}
export type Op = keyof Ops;

/** How a server's answer began. A header that was not there is empty. */
export type Answer = { readonly status: number; readonly disposition: string; readonly type: string };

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
  | { readonly on: 'toApp'; readonly tab: TabId; readonly url: string; readonly back?: boolean }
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
