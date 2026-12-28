import type { BrowserTab } from '../src/shared/channel.ts';
import type { TabId } from '../src/shared/names.ts';
import { complete } from './complete.ts';
import { isUsed, tellOpening } from './debug.ts';
import { tell } from './port.ts';
import { isWaiting, take } from './waiting.ts';
import { agentsWindow, isOurPage, laidOut } from './windows.ts';

const seen = (tab: chrome.tabs.Tab, agents: number | undefined): BrowserTab => ({
  id: (tab.id ?? chrome.tabs.TAB_ID_NONE) as TabId,
  windowId: tab.windowId,
  url: tab.url ?? '',
  title: tab.title ?? '',
  active: tab.active,
  complete: tab.status === 'complete',
  asleep: tab.discarded || tab.status === 'unloaded',
  agents: tab.windowId === agents,
});

export async function all(): Promise<BrowserTab[]> {
  const agents = await agentsWindow();
  const tabs = await chrome.tabs.query({});
  return tabs.filter((tab) => !isOurPage(tab) && !isWaiting(tab)).map((tab) => seen(tab, agents));
}

export async function create(): Promise<{ tab: TabId }> {
  const tab = await take();
  await complete(tab);
  // The browser unloads unused tabs to save memory, and what was typed there would vanish.
  const made = await chrome.tabs.update(tab, { autoDiscardable: false });
  // Vivaldi can finish loading a moved tab while its size is still 0 by 0.
  if (!made?.width || !made.height) await laidOut(tab);
  return { tab: tab as TabId };
}

async function appeared(tab: chrome.tabs.Tab): Promise<void> {
  const agents = await agentsWindow();
  if (tab.id === undefined || isOurPage(tab) || isWaiting(tab) || isUsed(tab.id)) return;
  tell({
    on: 'appeared',
    tab: tab.id as TabId,
    url: tab.pendingUrl ?? tab.url ?? '',
    agents: tab.windowId === agents,
  });
}

export function listen(): void {
  chrome.tabs.onRemoved.addListener((tab) => {
    tellOpening(tab);
    tell({ on: 'removed', tab: tab as TabId });
  });
  chrome.tabs.onCreated.addListener((tab) => void appeared(tab));
  chrome.tabs.onUpdated.addListener((tab, { url }) => {
    if (url !== undefined) tell({ on: 'address', tab: tab as TabId, url });
  });
}
