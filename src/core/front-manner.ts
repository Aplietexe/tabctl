// What window managers do differently (SPEC-EXTENDED.md, 2). One that is not known here is taken for one that does nothing of
// this.
export interface Manner {
  /** It can put a window right under another, and takes the keyboard from one that it puts there. */
  readonly isExact: boolean;
  /**
   * One that is put under another counts as used before it: right before it if both are of the same app, or before all windows
   * of the other app. It does that with a new window that does not want the keyboard and the one in front. For the others such
   * a window comes over all, and is the next one of Alt+Tab.
   */
  readonly isByApp: boolean;
  /** One of another desktop that begins to ask for attention comes up there, and counts as used last there. */
  readonly isCallUse: boolean;
  /** One that is not to stay over all others any more comes right under the one in front, and not over it. */
  readonly isUnderFront: boolean;
  /** If an app wants its window in front that is there already, nothing comes of it. For the others it comes over all. */
  readonly isIdle: boolean;
  /** If it is on another desktop, that one is shown. Others bring the window, or let it ask for attention. */
  readonly isGoing: boolean;
}

const NOTHING: Manner = {
  isExact: false,
  isByApp: false,
  isCallUse: false,
  isUnderFront: false,
  isIdle: false,
  isGoing: false,
};
const MANNERS: { readonly [name: string]: Partial<Manner> } = {
  Openbox: { isCallUse: true, isUnderFront: true },
  Xfwm4: { isExact: true },
  KWin: { isByApp: true, isIdle: true, isGoing: true },
};
export const mannerOf = (name: string): Manner => ({ ...NOTHING, ...MANNERS[name] });
