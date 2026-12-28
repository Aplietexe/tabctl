// Of a tab marked secret only the site is told and kept, once nobody needs the address to find the tab again.
import type { Gone, Tab } from './tabs.ts';

export const BLANK = 'about:blank';

export const siteOf = (address: string): string => {
  const [site] = /^[a-z][\w+.-]*:\/\/[^/?#]*/i.exec(address) ?? [];
  return site ? `${site}/` : address === BLANK ? BLANK : '';
};

export const asSecret = (tab: Tab): Tab => ({
  ...tab,
  secret: true,
  address: siteOf(tab.address),
  meanwhile: tab.meanwhile === undefined ? undefined : siteOf(tab.meanwhile),
});

/** The browser can give back an address with more in it than we kept before the restart. */
export function restoredAddress(saved: Pick<Tab, 'address' | 'secret'>, seen: string | undefined): string {
  if (!seen || seen === saved.address) return saved.address;
  return saved.secret ? siteOf(seen) : seen;
}

/** Where it was, for whoever asks for it. */
export const whereItWas = ({ address, secret }: Pick<Gone, 'address' | 'secret'>): string =>
  secret ? siteOf(address) : address;
