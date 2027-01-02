// What an agent's page opens comes up nowhere, if that can be: src/page/own-world/quiet.ts opens it without a click. Chrome
// blocks that, so for this moment the site may open something by itself. After a click it could have done so anyway.
import type { TabId } from '../src/shared/names.ts';
import { evaluate, giveClick, useClick } from './answers.ts';
import type { At } from './send.ts';

/** Chrome can hear of the tab a little later than the agent of the end of its click. */
const AFTER_MS = 1_000;
/** If nobody says that the click is over. */
const LONGEST_MS = 60_000;
/** A page that the debugger holds waits no longer for its turn, and for its tab. */
const [TURN_MS, OPENS_MS] = [300, 2_000];
let ending: ReturnType<typeof setTimeout> | undefined;
/** There is one setting for all tabs of a site, and it cannot be taken back for one site alone. */
let turn: PromiseWithResolvers<void> | undefined;

const takeBack = (): void => void chrome.contentSettings.popups.clear({}).catch(() => {});
function endsIn(ms: number): void {
  clearTimeout(ending);
  ending = setTimeout(() => {
    ending = undefined;
    over();
    takeBack();
  }, ms);
}
function over(): void {
  turn?.resolve();
  turn = undefined;
}
const later = (ms: number): Promise<false> => new Promise((done) => setTimeout(done, ms, false));
async function takesTurn(ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; turn;)
    if ((await Promise.race([turn.promise, later(end - Date.now())])) === false) return false;
  turn = Promise.withResolvers();
  return true;
}

async function sets(url: string, setting: 'allow' | 'block'): Promise<boolean> {
  const { protocol = '', origin } = URL.parse(url) ?? {};
  if (!/^https?:$/.test(protocol)) return false;
  await chrome.contentSettings.popups.set({ primaryPattern: `${origin}/*`, setting });
  // The person or a company can have said something else for good.
  return (await chrome.contentSettings.popups.get({ primaryUrl: url })).setting === setting;
}

/** An agent is about to follow a link, and `is` says whether that begins or is over. False: Chrome has to open it. */
export async function letsOpen(tab: TabId, is: boolean): Promise<boolean> {
  if (!is) {
    over();
    if (ending !== undefined) endsIn(AFTER_MS);
    return false;
  }
  if (!(await takesTurn(OPENS_MS))) return false;
  endsIn(LONGEST_MS);
  const { url = '' } = await chrome.tabs.get(tab);
  return sets(url, 'allow');
}

/** Only its text is used. It follows a link that is in no document, so nothing of the page hears of it. */
function follows(link: { readonly href: string; readonly rel: string }): boolean {
  const isMac = navigator.platform.startsWith('Mac');
  const own = Object.assign(document.createElement('a'), { ...link, target: '_blank' });
  if (!/^https?:$/.test(own.protocol)) return false;
  return own.dispatchEvent(new MouseEvent('click', { view: window, ctrlKey: !isMac, metaKey: isMac }));
}

/**
 * The debugger holds the page in `window.open`, and the page wants nothing of the new tab. So that opens here. Then the
 * page's own call goes on without a click, and Chrome blocks it. The page gets null, as it does for each tab of this kind.
 */
export async function opensQuietly(at: At, ours: number, { url, rel }: { url: string; rel: string }): Promise<void> {
  const tab = await chrome.tabs.get(at.tabId ?? -1);
  if (!tab.url || !(await takesTurn(TURN_MS))) return;
  endsIn(LONGEST_MS);
  const opened = Promise.withResolvers<true>();
  const hears = ({ sourceTabId }: { sourceTabId: number }): void => {
    if (sourceTabId === tab.id) opened.resolve(true);
  };
  chrome.webNavigation.onCreatedNavigationTarget.addListener(hears);
  try {
    if (!(await sets(tab.url, 'allow')) || !(await useClick(at, ours))) return;
    const { value } = await evaluate(at, ours, `(${String(follows)})(${JSON.stringify({ href: url, rel })})`, {
      returnByValue: true,
    });
    if (value === true && (await Promise.race([opened.promise, later(OPENS_MS)]))) await sets(tab.url, 'block');
    // Then the page's own call opens it, or says what is wrong with the address.
    else await giveClick(at, ours);
  } finally {
    chrome.webNavigation.onCreatedNavigationTarget.removeListener(hears);
    over();
    endsIn(AFTER_MS);
  }
}

/** A worker that was ended had no time for it. */
export const listen = takeBack;
