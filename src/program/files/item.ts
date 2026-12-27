// A download as the browser's own list has it, and what that says about the file.
// https://developer.chrome.com/docs/extensions/reference/api/downloads#type-DownloadItem
import type { JsonObject } from '../../shared/channel.ts';
import type { Unfinished } from '../../shared/facts/file.ts';
import { textIn } from '../messages.ts';

export interface Item {
  readonly id: number;
  /** Where the page's request went first, and where it ended. */
  readonly url: string;
  readonly finalUrl: string;
  /** Empty until the browser knows where it will save the file. */
  readonly filename: string;
  readonly state: string;
  readonly danger: string;
  readonly error: string;
  readonly received: number;
  readonly total: number;
  /** Of the file, once it is complete. */
  readonly size: number;
}

export function itemOf(from: JsonObject): Item {
  const number = (name: string): number => {
    const value = from[name];
    return typeof value === 'number' ? value : -1;
  };
  return {
    id: number('id'),
    url: textIn(from, 'url'),
    finalUrl: textIn(from, 'finalUrl'),
    filename: textIn(from, 'filename'),
    state: textIn(from, 'state'),
    danger: textIn(from, 'danger'),
    error: textIn(from, 'error'),
    received: number('bytesReceived'),
    total: number('totalBytes'),
    size: number('fileSize'),
  };
}

/** The list cuts long addresses, such as those that have the whole file in them. */
const CUT = 8_192;
export const sameAddress = (whole: string, inList: string): boolean =>
  whole === inList || (inList.length >= CUT && whole.startsWith(inList));

export interface Patience {
  /** To put a download on its list after the page's word for it. It does so in the same moment or not at all. */
  readonly listMs: number;
  readonly lookMs: number;
  /** To ask its own server whether a file is dangerous. */
  readonly dangerMs: number;
  /** To hand out a file whose last byte has arrived. It may still ask its server, which it does for up to 7 s. */
  readonly releaseMs: number;
  /** To decide where the file goes. It needs no time for that, unless it asks the person. */
  readonly placeMs: number;
}
export const PATIENCE: Patience = { listMs: 2_000, lookMs: 1_000, dangerMs: 1_500, releaseMs: 10_000, placeMs: 3_000 };

export interface Since {
  readonly danger: number;
  readonly received: number;
  readonly nowhere: number;
}
export const NOT_YET: Since = { danger: 0, received: 0, nowhere: 0 };

const FINE = /^(safe|accepted|allowlistedByPolicy|deepScannedSafe)$/;
const LOOKING = /^async/;

export type Seen =
  | { readonly is: 'complete' }
  | { readonly is: 'coming'; readonly since: Since }
  | { readonly is: 'unfinished'; readonly why: Unfinished };

export function look(item: Item, before: Since, now: number, patience: Patience): Seen {
  if (item.state === 'complete') return { is: 'complete' };
  if (item.state === 'interrupted')
    return { is: 'unfinished', why: dropped(item) ? { is: 'not secure' } : { is: 'broke off', error: item.error } };
  const flagged = !FINE.test(item.danger) && !LOOKING.test(item.danger);
  const all = item.total > 0 && item.received >= item.total;
  const since: Since = {
    danger: flagged ? before.danger || now : 0,
    received: all ? before.received || now : 0,
    nowhere: item.filename === '' ? before.nowhere || now : 0,
  };
  const past = (start: number, ms: number): boolean => start > 0 && now - start >= ms;
  if (past(since.danger, patience.dangerMs)) return { is: 'unfinished', why: { is: 'held back', danger: item.danger } };
  if (past(since.nowhere, patience.placeMs)) return { is: 'unfinished', why: { is: 'asks where' } };
  // Chrome does not say why. Seen for files that a page with https gets from a server without it: they stay like this.
  if (past(since.received, patience.releaseMs))
    return { is: 'unfinished', why: { is: 'held back', danger: held(item) } };
  return { is: 'coming', since };
}

/** Chrome drops a file without https that a page with https wants, and calls it cancelled. It has not even a name then. */
const dropped = (item: Item): boolean =>
  item.error === 'USER_CANCELED' && item.filename === '' && item.received <= 0 && overHttp(item);

const held = (item: Item): string =>
  overHttp(item) ? 'it came over a connection that is not secure' : 'the browser does not say why';

const overHttp = ({ url, finalUrl }: Item): boolean => [url, finalUrl].some((address) => address.startsWith('http:'));
