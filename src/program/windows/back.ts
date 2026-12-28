// Takes a tab back to the page it was at, after the browser put a page of its own there.
import type { TabId } from '../../shared/names.ts';
import type { Browser } from '../browser.ts';
import { objectIn, textIn } from '../messages.ts';
import { command } from './inside.ts';

/** The browser tells of the failure before its page is there. */
const COMES = 2_000;

export async function goBack(browser: Browser, tab: TabId): Promise<void> {
  for (const end = Date.now() + COMES; ; await new Promise((next) => setTimeout(next, 20))) {
    const { frameTree = null } = await command(browser, tab, null, 'Page.getFrameTree');
    const frame = objectIn(objectIn({ frameTree }, 'frameTree'), 'frame');
    if (textIn(frame, 'unreachableUrl')) break;
    if (Date.now() > end) return;
  }
  const { currentIndex, entries } = await command(browser, tab, null, 'Page.getNavigationHistory');
  const before = Array.isArray(entries) ? (entries as { id: number }[])[Number(currentIndex) - 1] : undefined;
  if (!before) return;
  const page = browser.pageOf(tab);
  await Promise.all([
    page?.waitForEvent('framenavigated', { predicate: (frame) => frame === page.mainFrame(), timeout: COMES }),
    command(browser, tab, null, 'Page.navigateToHistoryEntry', { entryId: before.id }),
  ]);
}
