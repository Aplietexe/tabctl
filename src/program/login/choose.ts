// Which saved login is meant, and which addresses it may go to. Decided from the address of the page alone.
import type { SavedLogin } from '../../shared/facts/login.ts';
import { mayReceive, registered, sameSite } from '../../shared/site.ts';

export interface Login extends SavedLogin {
  readonly id: string;
  readonly vault: string;
  readonly addresses: readonly string[];
}

export type Choice =
  | { readonly is: 'one'; readonly login: Login }
  | { readonly is: 'none saved' }
  | { readonly is: 'no such login' }
  | { readonly is: 'several saved'; readonly there: readonly Login[] }
  | { readonly is: 'not secure'; readonly site: string };

/** Password managers also keep the names of apps, such as android://…@com.example. That is not the site example.com. */
const isWeb = (address: string): boolean => !/^[a-z][a-z\d+.-]*:\/\//i.test(address) || /^https?:\/\//i.test(address);

export const mayGoTo = ({ addresses }: Login, address: string): boolean =>
  addresses.some((saved) => isWeb(saved) && mayReceive(address, saved));

const isFor = ({ addresses }: Login, address: string): boolean =>
  addresses.some((saved) => isWeb(saved) && sameSite(address, saved));

export function siteOf(address: string): string {
  if (!URL.canParse(address)) return address;
  const { hostname, href } = new URL(address);
  return registered(hostname) ?? (hostname || href);
}

const same = (one: string | undefined, other: string): boolean =>
  one !== undefined && one.trim().toLowerCase() === other.trim().toLowerCase();

export function choose(logins: readonly Login[], address: string, asked?: string): Choice {
  const named =
    asked === undefined ? logins : logins.filter(({ name, user }) => same(name, asked) || same(user, asked));
  if (named.length === 0 && asked !== undefined) return { is: 'no such login' };
  const here = named.filter((login) => isFor(login, address));
  const [first, ...others] = here;
  if (first) {
    if (!here.some((login) => mayGoTo(login, address))) return { is: 'not secure', site: siteOf(address) };
    return others.length === 0 ? { is: 'one', login: first } : { is: 'several saved', there: here };
  }
  if (asked === undefined) return { is: 'none saved' };
  const site = named[0]?.addresses.find(isWeb);
  return site === undefined ? { is: 'none saved' } : { is: 'not secure', site: siteOf(withScheme(site)) };
}

const withScheme = (address: string): string => (/^https?:\/\//i.test(address) ? address : `https://${address}`);
