// A page may open something without a click for a moment: right after an agent pressed a link that opens a new tab
// (src/page/own-world/quiet.ts). Chrome blocks that otherwise. After a click the page could have opened it anyway.
import type { TabId } from '../src/shared/names.ts';

/** Chrome can hear of the tab a little later than the agent of the end of its click. */
const AFTER_MS = 1_000;
/** If nobody says that the click is over. */
const LONGEST_MS = 60_000;
let ending: ReturnType<typeof setTimeout> | undefined;
const takeBack = (): void => void chrome.contentSettings.popups.clear({}).catch(() => {});

function endsIn(ms: number): void {
  clearTimeout(ending);
  ending = setTimeout(() => {
    ending = undefined;
    takeBack();
  }, ms);
}

/** `is`: from now on, or not any more. False: it stays blocked, such as where the person or a company has said so. */
export async function letsOpen(tab: TabId, is: boolean): Promise<boolean> {
  if (!is) {
    if (ending !== undefined) endsIn(AFTER_MS);
    return false;
  }
  const { url = '' } = await chrome.tabs.get(tab);
  const { protocol, origin } = URL.parse(url) ?? {};
  if (!protocol || !/^https?:$/.test(protocol)) return false;
  const isAllowed = async (): Promise<boolean> =>
    (await chrome.contentSettings.popups.get({ primaryUrl: url })).setting === 'allow';
  // Theirs, or from the press before.
  if (ending === undefined && (await isAllowed())) return true;
  endsIn(LONGEST_MS);
  await chrome.contentSettings.popups.set({ primaryPattern: `${origin}/*`, setting: 'allow' });
  return isAllowed();
}

/** A worker that was ended had no time for it. */
export const listen = takeBack;
