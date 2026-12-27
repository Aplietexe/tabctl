// What login() did. Never "signed in": only what was filled in and what the page shows next.
import { Address, line, listed, PageText, together } from '../answer.ts';
import type { Draft, Said } from '../answer.ts';

export type LoginFact = { readonly about: 'login'; readonly site: string } & (
  | {
      readonly is: 'filled in';
      readonly login: SavedLogin;
      /** Empty when the page asked for nothing but a code that is not saved. */
      readonly filled: readonly LoginField[];
      readonly next: AfterLogin;
    }
  | { readonly is: 'no field' }
  /** It shows a question, computes something, or the browser keeps cutting the connection to it. */
  | { readonly is: 'no answer' }
  | { readonly is: 'not secure'; readonly address: string }
  /** The browser warned of something that came into the tab, and the script or the person went on. */
  | { readonly is: 'went past a warning'; readonly address: string }
  /** The page was there before tabctl, and the browser does not say that it had no warning about it. */
  | { readonly is: 'not known'; readonly address: string }
  /** The form is on a page of the site, but what is typed into it would go somewhere else. */
  | { readonly is: 'sends elsewhere'; readonly address: string }
  /** `there`: the logins in the vault, for whatever site. */
  | { readonly is: 'none saved'; readonly there: readonly SavedLogin[] }
  | { readonly is: 'no such login'; readonly asked: string; readonly there: readonly SavedLogin[] }
  | { readonly is: 'several saved'; readonly there: readonly SavedLogin[] }
  | { readonly is: 'vault failed'; readonly error: string }
);
export type LoginField = 'user name' | 'password' | 'code';
export interface SavedLogin {
  readonly name: string;
  readonly user: string | undefined;
}
export type AfterLogin =
  | { readonly is: 'still asks'; readonly says: string | undefined }
  | { readonly is: 'asks no more'; readonly address: string; readonly title: string }
  | { readonly is: 'not known'; readonly address: string }
  /** The page asks for a one-time code, and the login has none. */
  | { readonly is: 'no code saved' }
  /** To a site the login is not for, before everything was filled in. */
  | { readonly is: 'moved away'; readonly missing: LoginField; readonly address: string }
  /** What stands in the field that is missing, or would be typed into it, would go to that address. */
  | { readonly is: 'sends elsewhere'; readonly missing: LoginField; readonly address: string }
  /** The vault did not give what is missing. */
  | { readonly is: 'not read'; readonly missing: LoginField; readonly error: string }
  /** Windows for signing in do that when they are done. */
  | { readonly is: 'tab closed' };

export function sayLogin(fact: LoginFact): readonly Draft[] {
  const site = new PageText(fact.site);
  switch (fact.is) {
    case 'filled in':
      return [line`${filled(fact)} ${next(fact)}`];
    case 'no field':
      return [
        line`Nothing was filled in for ${site}: the page shows no field for a user name or password that belongs to that site.`,
      ];
    case 'no answer':
      return [line`Nothing was filled in for ${site}: the page did not answer, so its fields are not known.`];
    case 'not secure':
      return [
        line`Nothing was filled in: ${new Address(fact.address)} is not a secure page of ${site}, and a saved login only goes to the site it was saved for.`,
      ];
    case 'went past a warning':
      return [
        line`Nothing was filled in at ${new Address(fact.address)}: something in this tab came although the browser warns of it, so anybody can have made its pages. A saved login never goes into such a tab, nor into one that it opened. If only another page was behind the warning, sign in in a new tab: open(url) without pastWarning, then login().`,
      ];
    case 'not known':
      return [
        line`Nothing was filled in at ${new Address(fact.address)}: this page was there before tabctl was connected to its tab, and the browser does not say that it came without a warning. Load it again with \`await page.reload()\`, then call login() again. If that does not help, sign in in a new tab: open(url), then login().`,
      ];
    case 'sends elsewhere':
      return [
        line`Nothing was filled in: the form would send it to ${new Address(fact.address)}, which is not a secure page of ${site}, and a saved login only goes to the site it was saved for.`,
      ];
    case 'none saved':
      return [
        line`Nothing was filled in: no login is saved for ${site}. ${there(fact.there)} The person can add one by copying it into the vault that tabctl uses.`,
      ];
    case 'no such login':
      return [
        line`Nothing was filled in: no saved login has the name or user ${new PageText(fact.asked, 80)}. ${there(fact.there)}`,
      ];
    case 'several saved':
      return [
        line`Nothing was filled in: several logins are saved for ${site}. Call login(page, name) with one of these: ${saved(fact.there)}.`,
      ];
    case 'vault failed':
      return [line`Nothing was filled in: the saved logins could not be read: ${new PageText(fact.error)}`];
  }
}

const one = ({ name, user }: SavedLogin): Said =>
  user === undefined
    ? line`${new PageText(name, 80)}`
    : line`${new PageText(name, 80)} (user ${new PageText(user, 80)})`;
const saved = (logins: readonly SavedLogin[]) => listed(logins.map(one), 20);
const there = (logins: readonly SavedLogin[]): Said =>
  logins.length ? line`There are: ${saved(logins)}.` : line`None is saved for any site.`;

type FilledIn = Extract<LoginFact, { is: 'filled in' }>;
const onlyUser = ({ filled: what }: FilledIn): boolean => what.length === 1 && what[0] === 'user name';

function filled(fact: FilledIn): Said {
  const { filled: what, login } = fact;
  if (what.length === 0) return line`Nothing was filled in with the saved login ${one(login)}.`;
  if (onlyUser(fact)) return line`Not signed in: only the user name of ${one(login)} was filled in.`;
  return line`Filled in the ${together(what.map((field) => line`${field}`))} of ${one(login)}.`;
}

function next(fact: FilledIn): Said {
  const after = fact.next;
  switch (after.is) {
    case 'still asks':
      return after.says?.trim()
        ? line`Not signed in: the page still asks, and says ${new PageText(after.says)}.`
        : line`Not signed in: the page still asks for it.`;
    case 'asks no more':
      return onlyUser(fact)
        ? line`Then no field for the password came. The page is now at ${new Address(after.address)} ${new PageText(after.title)}.`
        : line`The page does not ask for it any more. It is now at ${new Address(after.address)} ${new PageText(after.title)}. Check that it worked.`;
    case 'not known':
      return line`Whether the page still asks could not be seen: it moved on or was still loading. It is now at ${new Address(after.address)}. Check that it worked.`;
    case 'no code saved':
      return line`Not signed in: the page asks for a one-time code, and this login has none saved.`;
    case 'moved away':
      return line`Not signed in: before the ${after.missing} was filled in, the page moved to ${new Address(after.address)}, which is not a secure page that this login was saved for. Nothing was typed there.`;
    case 'sends elsewhere':
      return line`Not signed in: the ${after.missing} was not ${fact.filled.includes(after.missing) ? 'sent' : 'filled in'}, because the form would send it to ${new Address(after.address)}, which this login was not saved for.`;
    case 'not read':
      return line`Not signed in: the ${after.missing} could not be read from the vault: ${new PageText(after.error)}`;
    case 'tab closed':
      if (fact.filled.length === 0 || onlyUser(fact)) return line`Then the tab closed.`;
      return line`Then the tab closed, as windows for signing in do when they are done. Check that it worked.`;
  }
}
