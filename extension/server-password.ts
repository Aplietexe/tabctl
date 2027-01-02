// Servers that ask for a name and a password in a window of the browser, for the page or for any picture in it. In a tab
// that a script uses it would open over the person's window or keep the tab waiting, so it is answered as with "Cancel".
import type { TabId } from '../src/shared/names.ts';
import { onUsed, willBeUsed } from './debug.ts';
import { isPersonIn } from './focus.ts';
import { tell } from './port.ts';
import { agentsWindow } from './windows.ts';

interface Asks {
  readonly on: 'asksPassword';
  readonly tab: TabId;
  readonly url: string;
  readonly proxy: string | null;
}
/** Asked before any script used the tab. The next one that does hears of it. */
const untold = new Map<number, Asks>();

/** After a restart the browser can load an agent's tab by itself, and it would wait there for ever. */
async function isLeftAlone(tab: number): Promise<boolean> {
  const { windowId } = await chrome.tabs.get(tab);
  return windowId === (await agentsWindow()) && !isPersonIn(windowId);
}

type Details = chrome.webRequest.OnAuthRequiredDetails;
async function answerTo({ tabId, url, isProxy, challenger }: Details): Promise<chrome.webRequest.BlockingResponse> {
  if (!willBeUsed(tabId) && !(await isLeftAlone(tabId).catch(() => false))) return {};
  const proxy = isProxy ? `${challenger.host}:${challenger.port}` : null;
  const asks: Asks = { on: 'asksPassword', tab: tabId as TabId, url, proxy };
  // A script can have begun with it meanwhile.
  if (willBeUsed(tabId)) tell(asks);
  else untold.set(tabId, asks);
  // "Cancel" of one extension counts more than the login of another. That of a proxy or VPN belongs to the person.
  return isProxy ? {} : { cancel: true };
}

export function listen(): void {
  onUsed((used) => {
    for (const tab of used) {
      const asks = untold.get(tab);
      if (asks && untold.delete(tab)) tell(asks);
    }
  });
  chrome.tabs.onRemoved.addListener((tab) => void untold.delete(tab));
  chrome.webRequest.onAuthRequired.addListener(
    (details, decide) => {
      void answerTo(details).then(decide);
      return undefined;
    },
    { urls: ['<all_urls>'] },
    ['asyncBlocking'],
  );
}
