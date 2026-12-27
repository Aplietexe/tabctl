// "Site" as password managers mean it: the part of an address that someone can register. login.uni.edu and uni.edu are
// one, a.github.io and b.github.io are not. Which endings are shared by many owners is on the list of publicsuffix.org.
import { getDomain } from 'tldts';

function hostOf(address: string): string | undefined {
  if (!URL.canParse(address)) return undefined;
  const host = new URL(address).hostname.replace(/\.$/, '');
  return host === '' ? undefined : host;
}

/**
 * What someone registered, or undefined if there is no such part: an ending that many share, a name without dots, an IP
 * address.
 */
export function registered(host: string): string | undefined {
  const name = hostOf(`https://${host}`);
  return (name && getDomain(name, { allowPrivateDomains: true })) || undefined;
}

/** Two addresses or hosts of the same owner. What nobody can register, such as an IP address, only equals itself. */
export function sameSite(one: string, other: string): boolean {
  const [a, b] = [one, other].map((place) =>
    hostOf(/^[a-z][a-z\d+.-]*:\/\//i.test(place) ? place : `https://${place}`),
  );
  if (a === undefined || b === undefined) return false;
  return a === b || (registered(a) !== undefined && registered(a) === registered(b));
}

export function mayReceive(pageUrl: string, savedFor: string): boolean {
  if (!URL.canParse(pageUrl)) return false;
  const page = new URL(pageUrl);
  const host = page.hostname.replace(/\.$/, '');
  const thisMachine = /^127(\.\d+){3}$|^\[::1\]$|^(.+\.)?localhost$/.test(host);
  const secure = page.protocol === 'https:' || (page.protocol === 'http:' && thisMachine);
  return secure && sameSite(pageUrl, savedFor);
}
