// Servers that ask for one of the person's certificates. The browser shows them in a window, in Vivaldi together with the
// agents' window over the person's, and says nothing: the request just never leaves. So one that has not left after a while
// is looked at, and if it is this, it ends.
import type { TabId } from '../src/shared/names.ts';
import { isUsed } from './debug.ts';
import { tell } from './port.ts';
import { send } from './send.ts';
import { takeBack } from './focus.ts';
import { isKnownVivaldi } from './windows.ts';

/** Enough for a connection to the other end of the world. If not, the server sees one request more. */
const PATIENCE = 1_000;
const ASKS = 'net::ERR_SSL_CLIENT_AUTH_CERT_NEEDED';

/** By tab and the browser's number of the request. Null: it has left, and that it began is still to be told. */
const waiting = new Map<string, ReturnType<typeof setTimeout> | null>();
const ANSWERED = '';
/** What a look at a server ended with. All that wait for the same one share it, and an answer is kept. */
const looks = new Map<string, Promise<string>>();

/**
 * What a request of ours to this server ends with. If it asks for a certificate, the browser breaks off before anything is
 * sent. Else the server sees the request that every browser makes.
 */
async function ask(origin: string): Promise<string> {
  const url = `${origin}/favicon.ico`;
  const failed = Promise.withResolvers<string>();
  const hear = (end: { url: string; tabId: number; error: string }): void => {
    if (end.tabId === chrome.tabs.TAB_ID_NONE && end.url === url) failed.resolve(end.error);
  };
  chrome.webRequest.onErrorOccurred.addListener(hear, { urls: [`${origin}/*`] });
  try {
    await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: AbortSignal.timeout(PATIENCE) });
    return ANSWERED;
  } catch {
    return await Promise.race([failed.promise, new Promise<string>((late) => setTimeout(late, 500, 'too late'))]);
  } finally {
    chrome.webRequest.onErrorOccurred.removeListener(hear);
  }
}

function endOf(origin: string): Promise<string> {
  const look =
    looks.get(origin) ??
    ask(origin).then((end) => {
      if (end !== ANSWERED) looks.delete(origin);
      return end;
    });
  looks.set(origin, look);
  return look;
}

/**
 * What the page loads has to end before its frames do. When the browser's window for one of them closes, all others to this
 * server go on without a certificate, and the browser asks the person no more until it starts again.
 */
async function stopInside(tab: number): Promise<void> {
  const target = { tabId: tab, allFrames: true };
  const stopped = chrome.scripting.executeScript({ target, func: () => stop(), injectImmediately: true });
  await Promise.race([stopped.catch(() => {}), new Promise((late) => setTimeout(late, PATIENCE))]);
}

/**
 * The browser's window leaves the keyboard in the tab. When a page there makes room for a blank one or another site, Vivaldi
 * gives it to the new page, and brings the agents' window over the person's with it.
 */
const withKeyboard = new Set<number>();

export function listen(): void {
  chrome.tabs.onRemoved.addListener((tab) => withKeyboard.delete(tab));
  for (const event of [chrome.webNavigation.onBeforeNavigate, chrome.webNavigation.onCommitted])
    event.addListener(({ tabId, frameId }) => {
      if (frameId === 0 && withKeyboard.has(tabId) && isUsed(tabId)) void takeBack(Date.now());
    });
}

const ending = new Set<number>();
type Waits = { readonly tab: number; readonly url: string; readonly since: number; readonly still: () => boolean };

async function look({ tab, url, since, still }: Waits): Promise<void> {
  const { origin } = new URL(url);
  if ((await endOf(origin)) !== ASKS || !still() || ending.has(tab)) return;
  ending.add(tab);
  try {
    // A window that shows nothing yet has to show something, or Playwright never hands it to the script.
    const shows = (await chrome.tabs.get(tab)).url !== '';
    if (shows) {
      await stopInside(tab);
      await send({ tabId: tab }, 'Page.stopLoading');
    } else await send({ tabId: tab }, 'Page.navigate', { url: 'about:blank' });
    void takeBack(since);
    if (isKnownVivaldi()) withKeyboard.add(tab);
    tell({ on: 'asks', tab: tab as TabId, what: 'certificate', refused: true });
  } finally {
    ending.delete(tab);
  }
}

/** The first request of a window is out before the debugger is there. */
export function opened(tab: number): void {
  const since = Date.now();
  const late = async (): Promise<void> => {
    const { url, pendingUrl = '' } = await chrome.tabs.get(tab);
    if (!url && pendingUrl.startsWith('https:')) await look({ tab, url: pendingUrl, since, still: () => true });
  };
  // the tab can be gone
  setTimeout(() => void late().catch(() => {}), PATIENCE);
}

const LEFT = /^Network\.(requestWillBeSentExtraInfo|responseReceived|loadingFinished|loadingFailed)$/;

export function hears(tab: number, method: string, params: object = {}): void {
  const { requestId, request } = params as { requestId?: string; request?: { url: string } };
  const key = `${tab} ${requestId}`;
  if (method === 'Network.requestWillBeSent') {
    const before = waiting.get(key);
    if (before) clearTimeout(before);
    waiting.delete(key);
    const { url = '' } = request ?? {};
    if (before === null || !url.startsWith('https:')) return;
    const since = Date.now();
    const timer = setTimeout(() => {
      const still = (): boolean => waiting.get(key) === timer;
      void look({ tab, url, since, still })
        .catch(() => {})
        .finally(() => still() && waiting.delete(key));
    }, PATIENCE);
    waiting.set(key, timer);
  } else if (LEFT.test(method)) {
    const timer = waiting.get(key);
    if (timer) clearTimeout(timer);
    if (timer || !method.endsWith('ExtraInfo')) waiting.delete(key);
    else waiting.set(key, null);
  }
}
