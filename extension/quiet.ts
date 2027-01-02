// A page may open something without a click for a moment: right after an agent pressed a link that opens a new tab
// (src/page/own-world/quiet.ts). Chrome blocks that otherwise. After a click the page could have opened it anyway.
import type { TabId } from '../src/shared/names.ts';

const MOMENT_MS = 2_000;
let ending: ReturnType<typeof setTimeout> | undefined;
const takeBack = (): void => void chrome.contentSettings.popups.clear({}).catch(() => {});

/** False: it stays blocked, such as where the person or a company has said so. */
export async function letsOpen(tab: TabId): Promise<boolean> {
  const { url = '' } = await chrome.tabs.get(tab);
  const { protocol, origin } = URL.parse(url) ?? {};
  if (!protocol || !/^https?:$/.test(protocol)) return false;
  const isAllowed = async (): Promise<boolean> =>
    (await chrome.contentSettings.popups.get({ primaryUrl: url })).setting === 'allow';
  // Theirs, or from the press before.
  if (ending === undefined && (await isAllowed())) return true;
  clearTimeout(ending);
  ending = setTimeout(() => {
    ending = undefined;
    takeBack();
  }, MOMENT_MS);
  await chrome.contentSettings.popups.set({ primaryPattern: `${origin}/*`, setting: 'allow' });
  return isAllowed();
}

/** A worker that was ended had no time for it. */
export const listen = takeBack;
