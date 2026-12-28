// Servers that ask for one of the person's certificates. The browser shows them in a window, in Vivaldi together with the
// agents' window over the person's, and says nothing: the request just never leaves. So one that has not left after a while
// is looked at, and if it is this, it ends.
import type { TabId } from '../src/shared/names.ts';
import { isUsed } from './debug.ts';
import { tell } from './port.ts';
import { type At, send } from './send.ts';
import { takeBack } from './focus.ts';
import { isKnownVivaldi } from './windows.ts';

/** Enough for a connection to the other end of the world. If not, the server sees one request more. */
const PATIENCE = 1_000;
const ASKS = 'net::ERR_SSL_CLIENT_AUTH_CERT_NEEDED';
const HEADERS_FIRST = null;

type Paused = (refused: boolean) => void;
type Load = {
  readonly tab: Tab;
  readonly id: string;
  readonly origin: string;
  session: string | undefined;
  announced: boolean;
  timer?: ReturnType<typeof setTimeout>;
};
type Queue = { first: Load; readonly others: Map<Load, Paused> };
type Refusal = { readonly told: Set<Tab> };
type Routes = Map<string, string | undefined>;
type Tab = {
  readonly id: TabId;
  readonly waiting: Map<string, Load | null>;
  readonly routes: Map<string | undefined, Routes>;
  ending?: Refusal;
};
const tabs = new Map<number, Tab>();
/** The browser shares a certificate choice across tabs and frames, also while its window closes. */
const connecting = new Map<string, Queue | Refusal>();

function ended(tab: Tab): void {
  const refusal = tab.ending;
  if (!refusal) return;
  for (const [origin, decision] of connecting) if (decision === refusal) connecting.delete(origin);
  delete tab.ending;
}

export function use(id: number): void {
  const before = tabs.get(id);
  if (before) {
    ended(before);
    for (const request of before.waiting.keys()) finish(before, request, 'try next');
    tabs.delete(id);
  }
  if (isUsed(id)) tabs.set(id, { id: id as TabId, waiting: new Map(), routes: new Map() });
}

export function detached(id: number, session: string): void {
  const tab = tabs.get(id);
  if (!tab) return;
  tab.routes.delete(session);
  for (const load of tab.waiting.values()) if (load?.session === session) finish(tab, load.id, 'try next');
}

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

function tellRefusal(tab: Tab): void {
  tell({ on: 'asks', tab: tab.id, what: 'certificate', refused: true });
}

function refuse(load: Load, answer: Paused, told: Set<Tab>): void {
  forget(load);
  answer(true);
  if (told.has(load.tab)) return;
  told.add(load.tab);
  tellRefusal(load.tab);
}

async function look(now: Tab, origin: string, since: number, still: () => boolean): Promise<void> {
  const tab = now.id;
  if ((await endOf(origin)) !== ASKS || !still() || tabs.get(tab) !== now) return;
  const queue = connecting.get(origin);
  const refusal = now.ending ?? { told: new Set([now]) };
  // A popup can ask on its own while another tab has the first intercepted request.
  if (queue && 'first' in queue && queue.first.tab === now) {
    connecting.delete(origin);
    forget(queue.first);
    for (const [other, paused] of queue.others) refuse(other, paused, refusal.told);
  }
  if (!connecting.has(origin)) connecting.set(origin, refusal);
  if (now.ending) return;
  now.ending = refusal;
  try {
    // A window that shows nothing yet has to show something, or Playwright never hands it to the script.
    const shows = (await chrome.tabs.get(tab)).url !== '';
    if (tabs.get(tab) !== now) return;
    if (shows) {
      await stopInside(tab);
      if (tabs.get(tab) !== now) return;
      await send({ tabId: tab }, 'Page.stopLoading');
    } else await send({ tabId: tab }, 'Page.navigate', { url: 'about:blank' });
    if (tabs.get(tab) !== now) return;
    void takeBack(since);
    if (isKnownVivaldi()) withKeyboard.add(tab);
    tellRefusal(now);
  } finally {
    ended(now);
  }
}

/** The first request of a window is out before the debugger is there. */
export function opened(tab: number): void {
  const now = tabs.get(tab);
  if (!now) return;
  const since = Date.now();
  const late = async (): Promise<void> => {
    const { url, pendingUrl = '' } = await chrome.tabs.get(tab);
    if (tabs.get(tab) === now && !url && pendingUrl.startsWith('https:'))
      await look(now, new URL(pendingUrl).origin, since, () => true);
  };
  // the tab can be gone
  setTimeout(() => void late().catch(() => {}), PATIENCE);
}

function watch(load: Load): void {
  const { tab } = load;
  const since = Date.now();
  const still = (): boolean => tab.waiting.get(load.id) === load && load.timer === timer;
  const timer = setTimeout(() => {
    void look(tab, load.origin, since, still)
      .catch(() => {})
      .finally(() => still() && finish(tab, load.id, 'release all'));
  }, PATIENCE);
  load.timer = timer;
}

/** Fetch and Network can tell of the same request in either order. A redirect keeps its network number. */
function begin(tab: Tab, id: string, url: string, session: string | undefined): Load {
  const { origin } = new URL(url);
  const before = tab.waiting.get(id);
  if (before?.origin === origin) return before;
  if (before) finish(tab, id, 'try next');
  const load: Load = { tab, id, origin, session, announced: false };
  tab.waiting.set(id, load);
  watch(load);
  return load;
}

function stopTimer(load: Load): void {
  clearTimeout(load.timer);
  delete load.timer;
}

/** A script can answer a request itself. Only when it continues the request does the browser contact the site. */
export function paused(id: number, at: At, params: object, ours: boolean): boolean {
  const { requestId, networkId, request } = params as {
    requestId: string;
    networkId?: string;
    request: { url: string };
  };
  const tab = tabs.get(id);
  const load =
    tab && networkId && request.url.startsWith('https:') ? begin(tab, networkId, request.url, at.sessionId) : undefined;
  if (load) load.session = at.sessionId;
  if (ours) void proceed(at, { requestId }, load).catch(() => {});
  else if (tab) {
    if (load) stopTimer(load);
    const routes: Routes = tab.routes.get(at.sessionId) ?? new Map();
    routes.set(requestId, networkId);
    tab.routes.set(at.sessionId, routes);
  }
  return ours;
}

export function routed(at: At, method: string, params: object): Promise<object | undefined> {
  const { requestId, url } = params as { requestId: string; url?: string };
  const tab = tabs.get(at.tabId ?? -1);
  const routes = tab?.routes.get(at.sessionId);
  const network = routes?.get(requestId);
  routes?.delete(requestId);
  const load = network && tab?.waiting.get(network);
  if (method !== 'Fetch.continueRequest' || !load) return send(at, method, params);
  const next = url?.startsWith('https:') ? begin(load.tab, load.id, url, at.sessionId) : load;
  return proceed(at, params, next);
}

export function releaseRoutes(at: At): void {
  const tab = tabs.get(at.tabId ?? -1);
  if (!tab) return;
  const routes = tab.routes.get(at.sessionId);
  if (!routes) return;
  for (const requestId of routes.keys()) void routed(at, 'Fetch.continueRequest', { requestId }).catch(() => {});
  tab.routes.delete(at.sessionId);
}

function proceed(at: At, params: object, load?: Load): Promise<object | undefined> {
  const go = () => send(at, 'Fetch.continueRequest', params);
  if (!load) return go();
  const { requestId } = params as { requestId: string };
  return new Promise((resolve) => {
    const answer: Paused = (stop) =>
      resolve(stop ? send(at, 'Fetch.failRequest', { requestId, errorReason: 'Aborted' }) : go());
    const queue = connecting.get(load.origin);
    if (queue && 'told' in queue) return refuse(load, answer, queue.told);
    if (queue && queue.first !== load) {
      stopTimer(load);
      queue.others.set(load, answer);
      return;
    }
    if (!queue) connecting.set(load.origin, { first: load, others: new Map() });
    if (!load.timer) watch(load);
    answer(false);
  });
}

function forget(load: Load): void {
  clearTimeout(load.timer);
  load.tab.waiting.delete(load.id);
}

function finish(tab: Tab, id: string, how: 'release all' | 'try next'): void {
  const load = tab.waiting.get(id);
  if (!load) return void tab.waiting.delete(id);
  forget(load);
  const queue = connecting.get(load.origin);
  if (!queue || 'told' in queue) return;
  if (queue.first !== load) {
    const held = queue.others.get(load);
    queue.others.delete(load);
    held?.(false);
    return;
  }
  const next = how === 'try next' && queue.others.entries().next().value;
  if (next) {
    const [first, paused] = next;
    queue.others.delete(first);
    queue.first = first;
    watch(first);
    return paused(false);
  }
  connecting.delete(load.origin);
  for (const [other, paused] of queue.others) {
    watch(other);
    paused(false);
  }
}

const LEFT =
  /^Network\.(requestWillBeSentExtraInfo|requestServedFromCache|responseReceived|loadingFinished|loadingFailed)$/;

export function hears(tab: number, session: string | undefined, method: string, params: object = {}): void {
  const now = tabs.get(tab);
  if (!now) return;
  const { requestId: id, request } = params as { requestId?: string; request?: { url: string } };
  if (!id) return;
  if (method === 'Network.requestWillBeSent') {
    const { url = '' } = request ?? {};
    if (now.waiting.get(id) === HEADERS_FIRST || !url.startsWith('https:')) finish(now, id, 'try next');
    else begin(now, id, url, session).announced = true;
  } else if (LEFT.test(method)) {
    const sent = method.endsWith('ExtraInfo');
    const early = sent && !now.waiting.get(id)?.announced;
    finish(now, id, sent ? 'release all' : 'try next');
    if (early) now.waiting.set(id, HEADERS_FIRST);
  }
}
