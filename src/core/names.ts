// What the core calls things. The same shapes as in src/shared/names.ts, which the core may not import.
export type TabId = number & { readonly __tab: never };
export type JobId = string & { readonly __job: never };
/** A window on the screen, by its number in the X server. */
export type Win = number & { readonly __win: never };
export const NONE = 0 as Win;
/** The same by the number that Chrome gives it. */
export type WindowId = number & { readonly __window: never };
/** Milliseconds on the clock of whoever calls `step`. */
export type Time = number;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
