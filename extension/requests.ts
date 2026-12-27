// What the browser tells extensions of the requests of pages, for what the debugger does not say: what the page of a new
// window sends before the debugger is there, and when all of an answer has come.
import type { JsonObject } from '../src/shared/channel.ts';
import type { TabId } from '../src/shared/names.ts';
import { willBeUsed } from './debug.ts';
import { tell } from './port.ts';

const KINDS: Readonly<Record<string, string>> = { xmlhttprequest: 'Fetch', ping: 'Ping' };
type Told = Pick<chrome.webRequest.WebRequestDetails, 'tabId' | 'requestId' | 'url' | 'method' | 'type' | 'timeStamp'>;

interface Open {
  readonly what: string;
  waiting: (() => void)[] | undefined;
}
/** A window that a page opened. What the debugger missed there is told in its words, so the program follows it as all else. */
interface New {
  readonly open: Map<string, Open>;
  readonly heard: string[];
  frame: string | undefined;
  /** From now on the debugger misses nothing. */
  isOld: boolean;
}
const windows = new Map<number, New>();
/** On a busy computer the browser can tell of a request so long after it has left. */
const LATE = 2_000;
const MOMENT = 100;
const whatOf = (method: string, url: string): string => `${method} ${url}`;

export function opened(tab: TabId): (frame: string | undefined) => void {
  const window: New = { open: new Map(), heard: [], frame: undefined, isOld: false };
  windows.set(tab, window);
  const decideAll = (): void => {
    for (const [id, one] of window.open) decide(window, id, one);
  };
  return (frame) => {
    if (frame === undefined) return void windows.delete(tab);
    window.frame = frame;
    setTimeout(decideAll, MOMENT);
    setTimeout(() => {
      window.isOld = true;
      decideAll();
      if (!window.open.size) windows.delete(tab);
    }, LATE);
  };
}

export function hears(tab: number, { request }: { readonly request?: { method: string; url: string } }): void {
  if (request) windows.get(tab)?.heard.push(whatOf(request.method, request.url));
}

function decide({ open, heard }: New, id: string, one: Open): void {
  if (!one.waiting) return;
  const at = heard.indexOf(one.what);
  if (at < 0) for (const now of one.waiting) now();
  else {
    heard.splice(at, 1);
    open.delete(id);
  }
  one.waiting = undefined;
}

/** When what the pages asked for began. A request that the server sends on to another address begins again there. */
const times = new Map<string, number>();

function began(told: Told): undefined {
  if (isPages(told)) times.set(told.requestId, told.timeStamp);
  const window = windows.get(told.tabId);
  if (!window || window.isOld) return;
  const { requestId, url, method, type, timeStamp } = told;
  window.open.set(requestId, { what: whatOf(method, url), waiting: [] });
  const request = { url, method, headers: {} };
  say(told, 'requestWillBeSent', { type: KINDS[type] ?? '', wallTime: timeStamp / 1000, request });
}
function say({ tabId, requestId, timeStamp }: Told, method: string, params: JsonObject, isEnd = false): void {
  const window = windows.get(tabId);
  const one = window?.open.get(requestId);
  if (!window || !one) return;
  const about = { requestId: `first ${requestId}`, timestamp: timeStamp / 1000 };
  const now = (): void => {
    const all = { ...about, frameId: window.frame ?? '', ...params };
    tell({ on: 'cdp', tab: tabId as TabId, method: `Network.${method}`, params: all });
    if (isEnd) window.open.delete(requestId);
    if (window.isOld && !window.open.size) windows.delete(tabId);
  };
  if (!one.waiting) return now();
  one.waiting.push(now);
  if (isEnd && window.frame !== undefined) setTimeout(decide, MOMENT, window, requestId, one);
}
function answered(told: Told & { readonly statusCode: number }): void {
  const response = { url: told.url, status: told.statusCode, statusText: '', headers: {} };
  say(told, 'responseReceived', { response, hasExtraInfo: false });
}
function ended(told: Told & { readonly error?: string }): void {
  came(told);
  times.delete(told.requestId);
  if (told.error === undefined) say(told, 'loadingFinished', { encodedDataLength: 0 }, true);
  else say(told, 'loadingFailed', { errorText: told.error }, true);
}

/**
 * The debugger tells the end of an answer only once the page has read it. One that the page does not read and that nobody
 * may store has no end there. The page gets a moment to read it and to show what came of it.
 */
function came(told: Told): void {
  const at = times.get(told.requestId);
  if (at === undefined || !isPages(told)) return;
  setTimeout(tell, MOMENT, { on: 'came', tab: told.tabId as TabId, method: told.method, url: told.url, at });
}
const isPages = ({ tabId, type }: Told): boolean => type === 'xmlhttprequest' && willBeUsed(tabId);

/** For all tabs: a listener made when a window opens would come too late for what that sends at once. */
export function listen(): void {
  const all = { urls: ['<all_urls>'], types: Object.keys(KINDS) as chrome.webRequest.ResourceType[] };
  chrome.webRequest.onBeforeRequest.addListener(began, all);
  chrome.webRequest.onBeforeRedirect.addListener(came, all);
  chrome.webRequest.onResponseStarted.addListener(answered, all);
  chrome.webRequest.onCompleted.addListener(ended, all);
  chrome.webRequest.onErrorOccurred.addListener(ended, all);
}
