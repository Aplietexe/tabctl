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
export type Where = 'person' | 'back' | 'away';
/** Of a window on the screen, in points. */
export type Place = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
};
/**
 * A window of agents, or one of the person's in which an agent just pressed something or the page that it uses asked
 * something, or another one of theirs.
 */
export type Kind = 'agents' | 'pressed' | 'persons';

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
      readonly does?: Does;
      readonly mark?: string;
    };
    get: { readonly target: string };
  };
  detach: { give: { readonly tab: TabId }; get: null };
  /** The reply comes after any events already on their way from the extension. */
  sync: { give: object; get: null };
  /** Somebody watches the person's own clicks and the other apps, or not any more. */
  watched: { give: { readonly is: boolean }; get: null };
  /**
   * The answer to `inFront` with this `id`. `person`: they are in that window. `back`: bring the one that is `at` this place, or
   * without that the last one of theirs. `away`: there is nothing to do. With an `id` of 0 nobody had asked: then `away` says
   * that one is in front of which the extension has not told.
   */
  whose: { give: { readonly id: number; readonly is: Where; readonly at: Place | null }; get: null };
  earlyPermissions: { give: { readonly tab: TabId }; get: readonly EarlyPermission[] };
  ready: { give: { readonly tab: TabId }; get: null };
  /** An agent is about to follow a link, and the page of this tab opens another without a click then. Whether it can. */
  letsOpen: { give: { readonly tab: TabId; readonly is: boolean }; get: boolean };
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
  /**
   * A window came to the front, and the extension asks whether the person is there. The system has other names for windows,
   * and by now another one can be in front. So it is the one `at` this place.
   */
  | { readonly on: 'inFront'; readonly id: number; readonly kind: Kind; readonly at: Place }
  /**
   * The one for the tabs of agents has opened or came up, or one that a page of theirs opened (`isPopup`), and this is its
   * size. The person is not in it, so it belongs under all others.
   */
  | { readonly on: 'agentsWindow'; readonly isPopup: boolean; readonly width: number; readonly height: number }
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
