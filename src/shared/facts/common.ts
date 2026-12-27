import { line, listed, Word } from '../answer.ts';
import type { Hole, Name, Said } from '../answer.ts';

/** What has been asked and may not be answered yet, or never will be. */
export type Known<T> = { readonly known: T } | 'pending' | 'unknown';

/** Did the script run before this came up? Then it has failed there, and a sentence before this one says so. */
export type Ran = 'not at all' | 'until here';

/** How a sentence begins. */
export const ran = (how: Ran): Said => (how === 'not at all' ? line`Your script did not run. ` : line``);

/** A tab as it is named after what happened in it. It can be closed by the time the agent reads this. */
export interface Where {
  readonly tab: Name;
  readonly closed: boolean;
}
export const where = ({ tab, closed }: Where): Said => (closed ? line`(in ${tab}, since closed)` : line`(in ${tab})`);

/**
 * What a page sent to a server. No quotes: a method is one word and a path has no spaces. Without what follows the "?",
 * which is long and rarely says more.
 */
export interface Sent {
  /** Undefined: not known, as for the first page of a tab that another page opened. */
  readonly method: string | undefined;
  readonly url: string;
}
export function sent({ method, url }: Sent): Said {
  const path = URL.canParse(url) ? new URL(url).pathname : url;
  const where = line`${new Word(path, 200)}`;
  return method === undefined ? where : line`${new Word(method, 20)} ${where}`;
}
/** `waiting`: no server has answered. `coming`: the answer has begun and is not all there. */
export interface Open {
  readonly waiting: readonly Sent[];
  readonly coming: readonly Sent[];
}
export const list = (all: readonly Hole[], most: number): Said =>
  listed(
    all.map((one) => line`${one}`),
    most,
  );
