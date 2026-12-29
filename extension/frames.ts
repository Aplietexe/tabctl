// Puts guard.ts into the pages of tabs that a script has, and only there.
import type { TabId } from '../src/shared/names.ts';
import { isRead } from './debug.ts';
import type { GuardWorld } from './guard.ts';
import { tell } from './port.ts';

/** Next to this file, as the browser wants it: from the folder of the extension on. */
const GUARD = new URL('guard.js', import.meta.url).pathname.slice(1);

const inject = (target: chrome.scripting.InjectionTarget): Promise<void> =>
  chrome.scripting
    .executeScript({ target, files: [GUARD], injectImmediately: true })
    .then(() => {})
    // the page went away, or is one that browsers close to extensions
    .catch(() => {});

export const guard = (tabId: number): Promise<void> => inject({ tabId, allFrames: true });
/** No script has the tab any more. What it empties then would be missing to the person. */
export const rest = (tabId: number): Promise<void> =>
  chrome.scripting
    .executeScript({
      target: { tabId, allFrames: true },
      func: () => (globalThis as GuardWorld).tabctlLooks?.(true),
    })
    .then(() => {})
    .catch(() => {});

export function listen(): void {
  chrome.webNavigation.onCommitted.addListener(({ tabId, documentId }) => {
    if (documentId && isRead(tabId)) void inject({ tabId, documentIds: [documentId] });
  });
  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    const tab = sender.tab?.id;
    if (tab === undefined || typeof message !== 'object' || message === null) return;
    if ('password' in message && typeof message.password === 'string')
      tell({ on: 'password', tab: tab as TabId, text: message.password });
  });
}
