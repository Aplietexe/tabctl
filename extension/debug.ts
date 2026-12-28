import type { Does, JsonObject, Ops } from '../src/shared/channel.ts';
import type { TabId } from '../src/shared/names.ts';
import { onlyLeadsToApp } from './apps.ts';
import * as certificates from './certificates.ts';
import { guard, rest } from './frames.ts';
import { mayOpen } from './moves.ts';
import { tell } from './port.ts';
import { closesPrint, hearsPrint } from './prints.ts';
import * as requests from './requests.ts';
import { isRefused, post, send } from './send.ts';
import { isMac, sizeOf } from './sizes.ts';
import * as stops from './stops.ts';
import { unmark } from './waiting.ts';
import { agentsWindow, isShowing, isVivaldi, showOnce } from './windows.ts';

/**
 * `agents`: the tab is the agents' own. One of the person's is held as what a script does there (src/program/relay/use.ts).
 * `light`: held for a moment only to give the keyboard back; nothing in it changes.
 */
type Hold = 'agents' | Does | 'light';
const held = new Map<number, Hold>();
const askedAt = new Map<number, number>();
export const stillAsks = (tab: number, heardThrough: number): boolean => (askedAt.get(tab) ?? Infinity) <= heardThrough;

const listeners: ((used: readonly number[]) => void)[] = [];
export const onUsed = (listener: (used: readonly number[]) => void): void => void listeners.push(listener);
function hold(tab: number, as: Hold | null): void {
  const before = isUsed(tab);
  if (as) held.set(tab, as);
  else if (!held.delete(tab)) return;
  if (!as) certificateSessions.delete(tab);
  else if (!certificateSessions.has(tab)) certificateSessions.set(tab, new Set(['']));
  if (isUsed(tab) !== before) {
    certificates.use(tab);
    for (const session of certificateSessions.get(tab) ?? []) intercept(tab, session);
  }
  const used = [...held.keys()].filter(isUsed);
  for (const listener of listeners) listener(used);
}

const CERTIFICATES = { patterns: [{ urlPattern: 'https://*' }] };
const certificateSessions = new Map<number, Set<string>>();
function restoreInterception(tab: number, session: string): void {
  certificateSessions.get(tab)?.add(session);
  if (isUsed(tab)) intercept(tab, session);
}

function intercept(tabId: number, sessionId: string): void {
  const at = sessionId ? { tabId, sessionId } : { tabId };
  if (isUsed(tabId)) void post(at, 'Fetch.enable', CERTIFICATES);
  else void post(at, 'Fetch.disable');
}

/** An agent acts in the tab. Nothing in its page may open a window. */
export const isUsed = (tab: number): boolean => held.get(tab) === 'agents' || held.get(tab) === 'acts';
export const isRead = (tab: number): boolean => isUsed(tab) || held.get(tab) === 'reads';
const coming = new Set<number>();
export const willBeUsed = (tab: number): boolean => isUsed(tab) || coming.has(tab);
export const isAgents = (tab: number): boolean => held.get(tab) === 'agents';

export const seemInFront = (tab: number): Promise<unknown> =>
  send({ tabId: tab }, 'Emulation.setFocusEmulationEnabled', { enabled: true });

async function take(tabId: number): Promise<void> {
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
  } catch (error) {
    // held since before this worker was started again
    if (!String(error).includes('already attached')) throw error;
    await chrome.debugger.detach({ tabId });
    await chrome.debugger.attach({ tabId }, '1.3');
  }
}

/**
 * A page that holds a frame of another extension refuses the debugger until that frame is empty. Emptied while it still
 * loads, it fills again, and the browser does not list it.
 */
async function takeCleared(tab: number): Promise<void> {
  for (let left = 20; ; left--)
    try {
      return await take(tab);
    } catch (error) {
      if (left === 0 || !isRefused(error)) throw error;
      await guard(tab);
      await new Promise((next) => setTimeout(next, 50));
    }
}

/** A tab that the browser has put to sleep has no page to connect to. It wakes up as when the person goes to it. */
async function wake(tab: number): Promise<void> {
  const isAsleep = ({ discarded, status }: chrome.tabs.Tab): boolean => discarded || status === 'unloaded';
  if (!isAsleep(await chrome.tabs.get(tab))) return;
  coming.add(tab);
  const awake = new Promise<void>((done) => {
    const look = (id: number, _: object, now: chrome.tabs.Tab): void => {
      if (id !== tab || isAsleep(now)) return;
      chrome.tabs.onUpdated.removeListener(look);
      done();
    };
    chrome.tabs.onUpdated.addListener(look);
  });
  await chrome.tabs.reload(tab);
  await awake;
}

/** Tabs whose page has the size that a script chose. */
const chosen = new Set<number>();
/** The page of a tab behind others gets the size it would have by hand (sizes.ts). */
async function giveSize(tab: number, restoring = false): Promise<void> {
  if (chosen.has(tab) || (await isVivaldi())) return;
  const mac = isAgents(tab) && (await isMac());
  if (mac) await showOnce(tab);
  for (const [method, params] of await sizeOf(tab, isAgents(tab))) {
    if (restoring && !mac && method === 'Emulation.setVisibleSize') await restoreView(tab, params);
    else await send({ tabId: tab }, method, params);
  }
}

/** After a script's override Chrome can report success a whole paint before the page has its own size again. */
async function restoreView(tabId: number, size: object): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const resized = (source: chrome.debugger.DebuggerSession, method: string): void => {
    if (source.tabId === tabId && !source.sessionId && method === 'Page.frameResized') resolve();
  };
  chrome.debugger.onEvent.addListener(resized);
  let limit: ReturnType<typeof setTimeout> | undefined;
  try {
    await send({ tabId }, 'Emulation.setVisibleSize', size);
    // Allow for a 1.5 s pause of the painter. An unchanged view need never announce a resize.
    limit = setTimeout(resolve, 2_000);
    await promise;
  } finally {
    clearTimeout(limit);
    chrome.debugger.onEvent.removeListener(resized);
  }
}

export async function attach(give: Ops['attach']['give']): Promise<Ops['attach']['get']> {
  const { tab, agents, light, does = 'reads', mark } = give;
  const as: Hold = light ? 'light' : agents ? 'agents' : does;
  // Told of a window early, the program can ask for it while it is being connected already.
  await adopts.get(tab);
  const before = held.get(tab);
  if (as === 'agents' || as === 'acts') coming.add(tab);
  try {
    if (!before && !light) await wake(tab);
    if (!before) await (light || as === 'nothing' ? take(tab) : takeCleared(tab));
  } finally {
    coming.delete(tab);
  }
  try {
    if (!light) {
      hold(tab, as);
      if (!before || before === 'light') stops.watch(tab, isUsed(tab));
      stops.use(tab, isUsed(tab), mark);
      if (!before) await giveSize(tab);
      if (!before) await unmark(tab, (expression) => send({ tabId: tab }, 'Runtime.evaluate', { expression }));
      void (as === 'nothing' ? rest(tab) : guard(tab));
    } else if (!before) hold(tab, 'light');
    return { target: await targetOf(tab) };
  } catch (error) {
    // The browser can tell that a connection ended before it answers that it was made. The next try has to make it anew.
    if (String(error).includes('Debugger is not attached')) letGo(tab);
    throw error;
  }
}

async function targetOf(tab: number): Promise<string> {
  const { targetInfo } = (await send({ tabId: tab }, 'Target.getTargetInfo')) as { targetInfo: { targetId: string } };
  return targetInfo.targetId;
}

function letGo(tab: number): void {
  hold(tab, null);
  askedAt.delete(tab);
  chosen.delete(tab);
  framed.delete(tab);
  stops.forget(tab);
}

export async function detach(tab: number): Promise<void> {
  if (!held.has(tab)) return;
  letGo(tab);
  await chrome.debugger.detach({ tabId: tab });
}

export async function cut(tab: TabId, why: string): Promise<void> {
  if (!held.has(tab)) return;
  await detach(tab).catch(() => {});
  tell({ on: 'detached', tab, why });
}

export function detachAll(): void {
  for (const tab of held.keys()) void detach(tab).catch(() => {});
}

/** For a click or a key, which itself waits for nothing. */
export async function ready(tab: TabId): Promise<void> {
  await stops.before(tab, 'Input.', {});
}

/** When a frame that runs in a process of its own last came into a tab, or got another page. */
const framed = new Map<number, number>();
const PRINTS_MS = 1_000;
/** A page of a thousand sheets takes a minute. */
const PRINTED_MS = 90_000;
/**
 * With such a frame, Vivaldi now and then never finishes a PDF on a slow computer, and none after it in that tab. Right
 * after the frame came it was 5 in 530, and a second later 1 in 1,400.
 */
async function prints<T>(tab: number, run: () => Promise<T>): Promise<T> {
  for (let tries = 0; tries < 5; tries++) {
    const left = (framed.get(tab) ?? 0) + PRINTS_MS - Date.now();
    if (left <= 0) break;
    await new Promise((next) => setTimeout(next, left));
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const never = new Promise<never>((_, fail) => {
    const why = 'The browser does not finish this PDF, and makes no other one in this tab. Open the page in a new tab';
    timer = setTimeout(() => fail(Error(why)), PRINTED_MS);
  });
  return Promise.race([run(), never]).finally(() => clearTimeout(timer));
}

export async function command(give: Ops['cdp']['give']): Promise<object | undefined> {
  const { tab, session, method, params, notAfter = Infinity } = give;
  if (Date.now() > notAfter) throw Error('tooLate');
  const first = method.startsWith('Input.') ? null : stops.before(tab, method, params);
  if (first) await first;
  if ('userGesture' in params && params['userGesture'] === true) await mayOpen(tab);
  if (isUsed(tab)) closesPrint(method, params);
  const at = session ? { tabId: tab, sessionId: session } : { tabId: tab };
  if (method === 'Fetch.continueRequest' || method === 'Fetch.fulfillRequest' || method === 'Fetch.failRequest')
    return certificates.routed(at, method, params);
  if (method === 'Fetch.disable') {
    certificateSessions.get(tab)?.add(session ?? '');
    if (isUsed(tab)) {
      certificates.releaseRoutes(at);
      return send(at, 'Fetch.enable', CERTIFICATES);
    }
  }
  const goes = (): Promise<object | undefined> => send(at, method, params, give.heardThrough);
  const reply = method === 'Page.printToPDF' ? prints(tab, goes) : goes();
  if (method === 'Fetch.enable') {
    const sessions = certificateSessions.get(tab);
    if (sessions?.delete(session ?? '')) void reply.catch(() => sessions.add(session ?? ''));
  }
  const answer = await reply;
  if (method === 'Emulation.setDeviceMetricsOverride') chosen.add(tab);
  if (method === 'Emulation.clearDeviceMetricsOverride') {
    chosen.delete(tab);
    await giveSize(tab, true);
  }
  return answer;
}

const opening = new Map<number, { readonly opener: TabId; readonly url: string }>();

/**
 * The program hears of a window before it hears anything else about it. One that is only there for a download can be
 * refused its page, and be gone, before the debugger is there: on a slow Windows, one of ten.
 */
export function tellOpening(tab: number, attached = false): void {
  const window = opening.get(tab);
  if (!window) return;
  opening.delete(tab);
  tell({ on: 'popup', tab: tab as TabId, ...window, attached });
}
const adopts = new Map<number, Promise<boolean>>();

/**
 * A page that an agent uses opened a window. It is connected here and at once: a question that it asks before that is
 * closed by the browser itself, or stops this window and the one that opened it.
 */
async function adopt(tab: TabId, opener: TabId, url: string): Promise<boolean> {
  opening.set(tab, { opener, url });
  const heard = requests.opened(tab);
  let attached = true;
  coming.add(tab);
  try {
    await take(tab);
    stops.watch(tab, true);
    hold(tab, isAgents(opener) ? 'agents' : 'acts');
  } catch {
    attached = false;
  }
  coming.delete(tab);
  tellOpening(tab, attached);
  if (!attached) {
    heard(undefined);
    return false;
  }
  certificates.opened(tab);
  // From here on the browser hands over the page's questions. No waiting: a question that is open stops the replies.
  void post({ tabId: tab }, 'Page.enable');
  void Promise.all([targetOf(tab), post({ tabId: tab }, 'Network.enable')]).then(
    ([frame]) => heard(frame),
    () => heard(undefined),
  );
  // Writes out once what the browser noted before, such as a question that it suppressed.
  void post({ tabId: tab }, 'Log.enable').then(() => post({ tabId: tab }, 'Log.disable'));
  void guard(tab);
  return true;
}

export function listen(adopted: (tab: number) => void): void {
  certificates.listen();
  chrome.debugger.onEvent.addListener((source, method, params) => {
    if (source.tabId === undefined) return;
    const { targetInfo, sessionId } = (params ?? {}) as { targetInfo?: { type: string }; sessionId?: string };
    if (targetInfo?.type === 'iframe' || (source.sessionId && method === 'Page.frameNavigated'))
      framed.set(source.tabId, Date.now());
    if (sessionId && method === 'Target.attachedToTarget' && targetInfo?.type === 'iframe')
      restoreInterception(source.tabId, sessionId);
    if (sessionId && method === 'Target.detachedFromTarget') {
      certificateSessions.get(source.tabId)?.delete(sessionId);
      certificates.detached(source.tabId, sessionId);
    }
    if (stops.hears(source.tabId, source.sessionId, method, params)) return;
    if (isUsed(source.tabId)) {
      if (method === 'Fetch.requestPaused') {
        const ours = certificateSessions.get(source.tabId)?.has(source.sessionId ?? '') ?? false;
        if (certificates.paused(source.tabId, source, params ?? {}, ours)) return;
      }
      certificates.hears(source.tabId, source.sessionId, method, params);
      hearsPrint(method, params);
    }
    if (method === 'Network.requestWillBeSent') requests.hears(source.tabId, params ?? {});
    const event = tell({
      on: 'cdp',
      tab: source.tabId as TabId,
      ...(source.sessionId ? { session: source.sessionId } : {}),
      method,
      params: (params ?? {}) as JsonObject,
    });
    if (method === 'Page.javascriptDialogOpening') askedAt.set(source.tabId, event);
    if (method === 'Page.javascriptDialogClosed') askedAt.delete(source.tabId);
  });
  chrome.debugger.onDetach.addListener((source, why) => {
    if (source.tabId === undefined) return;
    letGo(source.tabId);
    tell({ on: 'detached', tab: source.tabId as TabId, why });
  });
  chrome.tabs.onActivated.addListener(({ windowId }) => {
    if (isShowing()) return;
    void agentsWindow().then((window) => {
      if (windowId !== window) return;
      for (const [tab, as] of held) if (as === 'agents') void giveSize(tab).catch(() => {});
    });
  });
  // Not tabs.onCreated: there Vivaldi names the tab in front as the one that opened it.
  chrome.webNavigation.onCreatedNavigationTarget.addListener(({ tabId, sourceTabId, url }) => {
    if (!isUsed(sourceTabId) || onlyLeadsToApp(tabId, sourceTabId, url)) return;
    const adopting = adopt(tabId as TabId, sourceTabId as TabId, url);
    adopts.set(
      tabId,
      adopting.finally(() => adopts.delete(tabId)),
    );
    void adopting.then((done) => done && adopted(tabId));
  });
}
