// What the judge knows about one tab.
import type { JobId, TabId } from '../../../src/core/names.ts';

const HOUR = 3600 * 1000;
type Why = 'idle' | 'restart' | 'script' | 'person';

export interface Record_ {
  readonly ours: boolean;
  /** The program knows that it is the agents'. */
  mine: boolean;
  /** It knew so when it was told that the tab is closed. */
  wasMine: boolean;
  /** When a script last had it, or when it was made. */
  used: number;
  address: string;
  siteOnly?: boolean;
  /** Where it was when a script last had it. The person may have gone on by themselves since. */
  itsAddress?: string;
  /** The program has heard from the page itself where it is. */
  news?: true;
  /** It is the page of a window that stood still, opened again for this job. */
  windowOf?: JobId;
  /** How long it may go unused, in milliseconds. Two values where the browser brought back one of several lost tabs:
   *  which one it is, only the core decides. */
  keep: readonly [shortest: number, longest: number];
  secret: boolean;
  /** The window that opened it, which was not announced itself yet. */
  waitsFor?: TabId;
  listened: boolean;
  /** The program was told that it is closed. */
  why?: Why | undefined;
  /** It was told so, and has not ended since. */
  sawIt?: boolean;
  /** Our order to close it was out for so long that the program may have forgotten it. */
  orWhy?: Why;
  scriptCloses: boolean;
  wentAt: number;
  /** Since when our order to close it is out. */
  closing?: number | undefined;
  /** A page opened it, and it has not been connected since then. */
  window?: { readonly since: number; heard: boolean } | undefined;
  /** When we ordered to connect it, and when the browser answered. */
  connecting?: number | undefined;
  /** When it was last cut or let go. */
  wasCut?: number;
  /** As far as the program has heard. */
  connected?: boolean;
  /** When it ordered that the connection ends, unless it has ordered a new one since. */
  letGo?: number | undefined;
  /** The mark on the last order. */
  attempt?: number;
  answered?: number | undefined;
  /** The browser brought it back after a restart, as this one. */
  back?: TabId | undefined;
  /** No other tab could have been meant. */
  taken?: boolean;
  /** The browser brought it back, and before that its page had been opened again. */
  isCopy: boolean;
  /** Made by us and not given to a script yet. */
  fresh: boolean;
  appeared: number;
  /** It did not answer, and we stopped trying. */
  givenUp: boolean;
}
export const record = (ours: boolean, address: string): Record_ => ({
  ours,
  mine: false,
  wasMine: false,
  used: 0,
  address,
  keep: [2 * HOUR, 2 * HOUR],
  secret: false,
  listened: false,
  scriptCloses: false,
  wentAt: 0,
  fresh: false,
  appeared: 0,
  givenUp: false,
  isCopy: false,
});
