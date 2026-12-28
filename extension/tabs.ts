import type { BrowserTab } from '../src/shared/channel.ts';
import type { TabId } from '../src/shared/names.ts';
import { isUsed, tellOpening } from './debug.ts';
import { tell } from './port.ts';
import { agentsWindow, isOurPage, openAgentsWindow } from './windows.ts';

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
  return tabs.filter((tab) => !isOurPage(tab)).map((tab) => seen(tab, agents));
}

export async function create(): Promise<{ tab: TabId }> {
  const windowId = await openAgentsWindow();
  const { id, status } = await chrome.tabs.create({ url: 'about:blank', windowId, active: false });
  if (id === undefined) throw Error('The browser did not open a tab.');
  if (status !== 'complete') await complete(id);
  // The browser unloads unused tabs to save memory, and what was typed there would vanish.
  await chrome.tabs.update(id, { autoDiscardable: false });
  return { tab: id as TabId };
}

async function complete(tab: number): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const updated = (id: number, change: { status?: string | undefined }) => {
    if (id === tab && change.status === 'complete') resolve();
  };
  const removed = (id: number) => {
    if (id === tab) reject(Error(`No tab with id: ${tab}.`));
  };
  chrome.tabs.onUpdated.addListener(updated);
  chrome.tabs.onRemoved.addListener(removed);
  try {
    // The tab may have loaded between creation and registering the listeners.
    void chrome.tabs.get(tab).then((now) => updated(tab, now), reject);
    await promise;
  } finally {
    chrome.tabs.onUpdated.removeListener(updated);
    chrome.tabs.onRemoved.removeListener(removed);
  }
}

async function appeared(tab: chrome.tabs.Tab): Promise<void> {
  const agents = await agentsWindow();
  if (tab.id === undefined || isOurPage(tab) || isUsed(tab.id)) return;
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
