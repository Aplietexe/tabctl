// Servers that ask for a name and a password in a window of the browser, for the page or for any picture in it. In a tab
// that a script uses it would open over the person's window or keep the tab waiting, so it is answered as with "Cancel".
import type { TabId } from '../src/shared/names.ts';
import { willBeUsed } from './debug.ts';
import { tell } from './port.ts';

export function listen(): void {
  chrome.webRequest.onAuthRequired.addListener(
    ({ tabId, url, isProxy, challenger }, decide) => {
      const used = willBeUsed(tabId);
      const proxy = isProxy ? `${challenger.host}:${challenger.port}` : null;
      if (used) tell({ on: 'asksPassword', tab: tabId as TabId, url, proxy });
      // "Cancel" of one extension counts more than the login of another. That of a proxy or VPN belongs to the person.
      decide?.(used && !isProxy ? { cancel: true } : {});
    },
    { urls: ['<all_urls>'] },
    ['asyncBlocking'],
  );
}
