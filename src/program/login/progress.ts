// What to do next while someone signs in, decided from what the page shows and what it got so far.
import type { Look } from '../../page/login.ts';
import type { AfterLogin, LoginField } from '../../shared/facts/login.ts';
import { whatIsAsked } from './form.ts';

export interface Progress {
  readonly filled: ReadonlySet<LoginField>;
  /** Sent off too. Each only once, so that a wrong password does not close the account. */
  readonly sent: ReadonlySet<LoginField>;
  readonly before: { readonly document: string; readonly says: readonly string[] } | undefined;
  readonly addresses: ReadonlySet<string>;
}

export interface Shown<P extends { readonly look: Look } = { readonly look: Look }> {
  readonly address: string;
  readonly top: Look | undefined;
  readonly places: readonly P[];
  readonly quietMs: number;
  readonly isBusy: boolean;
  /** The page, or a frame that can have the fields, did not answer. */
  readonly isSilent: boolean;
}

export interface Turn<P> {
  readonly place: P;
  readonly parts: readonly { readonly field: LoginField; readonly at: readonly number[] }[];
}
const has = ({ parts }: Turn<unknown>, wanted: LoginField): boolean => parts.some(({ field }) => field === wanted);

/** How long the page shows nothing new before that counts, in ms. */
const QUIET = {
  /** Before typing: what is just being built is replaced in a moment. */
  beforeTyping: 100,
  /** Only a user name: the field for the password may come a moment later. */
  onlyUser: 500,
  /** It asks for nothing. Its scripts may still send it on. */
  asksNothing: 1_000,
  noField: 3_000,
  /** After the user name some pages first ask their server how this person signs in. */
  noPassword: 5_000,
  asksWithMessage: 300,
  asksInNewDocument: 1_500,
  asksUnchanged: 3_000,
} as const;
const PATIENCE_MS = { first: 10_000, answer: 20_000, after: 15_000 } as const;
/** A document that still loads after this is used all the same: some never end. */
const LOADING_MS = 3_000;

export const withoutQuery = (address: string): string => address.replace(/[?#].*$/s, '');

const asked = (look: Look, { sent }: Progress) => whatIsAsked(look, sent.has('password') ? 'password' : 'nothing');

export function turnIn<P extends { readonly look: Look }>(
  { places }: Shown<P>,
  progress: Progress,
): Turn<P> | undefined {
  const { sent } = progress;
  const turns = places.flatMap((place): Turn<P>[] => {
    const all = asked(place.look, progress);
    const password = sent.has('password') ? undefined : all.password;
    // Next to the password that was sent already it is the same form again, not the next step.
    const code = sent.has('code') || all.password !== password ? [] : all.code;
    // The page of the password often shows the user name again, and has filled it in.
    const isMissing = !sent.has('user name') || place.look.fields[all.user ?? -1]?.isEmpty === true;
    const user = isMissing ? all.user : undefined;
    if (password === undefined && code.length === 0 && (user === undefined || sent.size > 0)) return [];
    const at = (index: number | undefined): readonly number[] => (index === undefined ? [] : [index]);
    const parts = [
      { field: 'user name', at: at(user) },
      { field: 'password', at: at(password) },
      { field: 'code', at: code },
    ] as const;
    return [{ place, parts: parts.filter((part) => part.at.length > 0) }];
  });
  const rank = (turn: Turn<P>): number => (has(turn, 'password') ? 2 : 0) + (has(turn, 'code') ? 1 : 0);
  return turns.toSorted((one, other) => rank(other) - rank(one))[0];
}

export function isReady(turn: Turn<{ readonly look: Look }>, { quietMs }: Shown, waited: number): boolean {
  if (waited > PATIENCE_MS.first) return true;
  if (turn.place.look.isLoading && waited < LOADING_MS) return false;
  const onlyUser = !has(turn, 'password') && !has(turn, 'code');
  return quietMs >= (onlyUser ? QUIET.onlyUser : QUIET.beforeTyping);
}

/** `waited`: since Enter, or since login() began when nothing was sent yet. */
export function outcome(
  shown: Shown,
  progress: Progress,
  waited: number,
  may: (address: string) => boolean,
): AfterLogin | 'no field' | 'no answer' | undefined {
  const { address, top, places, quietMs, isSilent } = shown;
  const isBusy = shown.isBusy || isSilent;
  const { filled, sent, before } = progress;
  // What stood still before Enter says nothing about the answer to it.
  const isStill = (ms: number): boolean => !isBusy && Math.min(quietMs, waited) >= ms;
  if (filled.size === 0 && isSilent) return waited > PATIENCE_MS.answer ? 'no answer' : undefined;
  if (filled.size === 0) return waited > PATIENCE_MS.first || isStill(QUIET.noField) ? 'no field' : undefined;

  const isLate = waited > PATIENCE_MS.after;
  const notKnown: AfterLogin | undefined = isLate ? { is: 'not known', address } : undefined;
  if (!top) return notKnown;
  const onlyUser = !filled.has('password') && !filled.has('code');
  const asksNoMore: AfterLogin = { is: 'asks no more', address, title: top.title };
  if (!top.origins.every(may)) {
    if (!isLate && !isStill(QUIET.asksNothing)) return undefined;
    if (onlyUser) return { is: 'moved away', missing: 'password', address };
    if (!sent.has('code') && asked(top, progress).code.length > 0)
      return { is: 'moved away', missing: 'code', address };
    return isBusy ? notKnown : asksNoMore;
  }

  const says = places.flatMap(({ look }) => look.says.filter((text) => before?.says.includes(text) !== true));
  const again = places.find(({ look }) => {
    const { user, password, code } = asked(look, progress);
    if (password !== undefined || code.length > 0) return true;
    // Inside, a page may ask for the address of someone else. Back at the first step it asks for one's own.
    return user !== undefined && (onlyUser || says.length > 0 || progress.addresses.has(withoutQuery(address)));
  });
  if (!again) return isStill(onlyUser ? QUIET.noPassword : QUIET.asksNothing) ? asksNoMore : notKnown;
  const isNew = again.look.document !== before?.document;
  const quiet = says.length > 0 ? 'asksWithMessage' : isNew ? 'asksInNewDocument' : 'asksUnchanged';
  if (!isStill(QUIET[quiet])) return notKnown;
  const all = says.length > 0 ? says : again.look.says;
  return { is: 'still asks', says: all.length > 0 ? all.join(' ') : undefined };
}
