import type { Protocol } from 'devtools-protocol';
import type { Does, JsonObject, Ops } from '../src/shared/channel.ts';
import type { TabId } from '../src/shared/names.ts';
import { onlyLeadsToApp } from './apps.ts';
import * as certificates from './certificates.ts';
import { guard, rest } from './frames.ts';
import { tell } from './port.ts';
import * as requests from './requests.ts';
import { type At, isRefused, post, send } from './send.ts';
import { isMac, sizeOf } from './sizes.ts';
import * as stops from './stops.ts';
import { agentsWindow, isShowing, showOnce } from './windows.ts';

type Hold = 'agents' | Does;
const held = new Map<number, Hold>();
const askedAt = new Map<number, number>();
export const stillAsks = (tab: number, heardThrough: number): boolean => (askedAt.get(tab) ?? Infinity) <= heardThrough;

const listeners: ((used: readonly number[]) => void)[] = [];
export const onUsed = (listener: (used: readonly number[]) => void): void => void listeners.push(listener);
function hold(tab: number, as: Hold | null): void {
  const wasUsed = isUsed(tab);
  const previous = held.get(tab);
  if (as) held.set(tab, as);
  else if (!held.delete(tab)) return;
  if (!as) certificateSessions.delete(tab);
  else if (!certificateSessions.has(tab)) certificateSessions.set(tab, new Set(['']));
  if (as !== previous) certificates.use(tab);
  if (isUsed(tab) !== wasUsed) {
    for (const session of certificateSessions.get(tab) ?? []) intercept(tab, session);
  }
  tellUsed();
}
function tellUsed(): void {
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
/** Also for a while after that: what its page does then can come of what an agent did. */
export const wasUsed = (tab: number): boolean => isUsed(tab) || held.get(tab) === 'nothing';
const coming = new Set<number>();
/** Nobody let go of these again. One that sleeps can take long to connect, and the program does not wait for ever. */
const wanted = new Set<number>();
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
  if (chosen.has(tab)) return;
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
  const { tab, agents, does = 'reads', mark } = give;
  const as: Hold = agents ? 'agents' : does;
  wanted.add(tab);
  // Told of a window early, the program can ask for it while it is being connected already.
  await adopts.get(tab);
  const before = held.has(tab);
  if (!before) {
    if (as === 'agents' || as === 'acts') coming.add(tab);
    try {
      await wake(tab);
      await (as === 'nothing' ? take(tab) : takeCleared(tab));
    } finally {
      coming.delete(tab);
      tellUsed();
    }
  }
  if (!wanted.has(tab)) {
    await release(tab);
    throw Error('Nobody uses the tab any more.');
  }
  try {
    hold(tab, as);
    if (!before) stops.watch(tab, isUsed(tab));
    stops.use(tab, isUsed(tab), mark);
    if (!before) await giveSize(tab);
    void (as === 'nothing' ? rest(tab) : guard(tab));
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
  for (const [id, script] of startingWorkers) if (script.parent.tabId === tab) startingWorkers.delete(id);
  for (const [session, script] of workerScripts) if (script.parent.tabId === tab) workerScripts.delete(session);
  askedAt.delete(tab);
  chosen.delete(tab);
  stops.forget(tab);
}

async function release(tab: number): Promise<void> {
  letGo(tab);
  await chrome.debugger.detach({ tabId: tab });
}

export async function detach(tab: number): Promise<void> {
  wanted.delete(tab);
  if (held.has(tab)) await release(tab);
}

export async function cut(tab: TabId, why: string): Promise<void> {
  if (!held.has(tab)) return;
  await detach(tab).catch(() => {});
  tell({ on: 'detached', tab, why });
}

export function detachAll(): void {
  for (const tab of [...wanted, ...held.keys()]) void detach(tab).catch(() => {});
}

/** For a click or a key, which itself waits for nothing. */
export async function ready(tab: TabId): Promise<void> {
  await stops.before(tab, 'Input.', {});
}

/** A page of a thousand sheets takes a minute. */
const PRINTED_MS = 90_000;
function printed<T>(pdf: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const never = new Promise<never>((_, fail) => {
    const why = 'The browser did not finish this PDF in time. Open the page in a new tab';
    timer = setTimeout(() => fail(Error(why)), PRINTED_MS);
  });
  return Promise.race([pdf, never]).finally(() => clearTimeout(timer));
}

export async function command(give: Ops['cdp']['give']): Promise<object | undefined> {
  const { tab, session, method, params, heardThrough } = give;
  const first = method.startsWith('Input.') ? null : stops.before(tab, method, params);
  if (first) await first;
  const at = session ? { tabId: tab, sessionId: session } : { tabId: tab };
  if (method === 'Fetch.continueRequest' || method === 'Fetch.fulfillRequest' || method === 'Fetch.failRequest')
    return certificates.routed(at, method, params);
  if (method === 'Fetch.disable') {
    certificateSessions.get(tab)?.add(session ?? '');
    if (isUsed(tab)) return send(at, 'Fetch.enable', CERTIFICATES);
  }
  const reply = send(at, method, params, heardThrough);
  if (method === 'Page.printToPDF') return printed(reply);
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

// Chrome starts the script request in the parent, then gives the response and its end to the worker.
// Its target id is the request id, even when the page loads the very same URL as a regular script.
const workerScripts = new Map<string, { readonly parent: At; requestId?: string; timestamp: number }>();
const startingWorkers = new Map<
  string,
  { readonly parent: At; readonly timestamp: number; headers: boolean; seen: boolean }
>();
const targetsNow = () => chrome.debugger.getTargets().catch(() => undefined);

async function watchWorker(parent: At, requestId: string, timestamp: number): Promise<void> {
  const worker = { parent, timestamp, headers: false, seen: false };
  startingWorkers.set(requestId, worker);
  const targets = await targetsNow();
  if (targets?.some((target) => target.id === requestId)) worker.seen = true;
  else if (startingWorkers.get(requestId) === worker) startingWorkers.delete(requestId);
}

// Before headers Chrome lists a worker by id but does not attach to it. If it is stopped then, the target
// disappears without an event. Late headers can arrive after the page's last lifecycle event.
async function checkWorkers(tab: number): Promise<void> {
  const pending = [...startingWorkers].filter(([, s]) => s.parent.tabId === tab && s.seen && s.headers);
  if (!pending.length) return;
  const targets = await targetsNow();
  if (!targets) return;
  for (const [id, script] of pending) {
    if (startingWorkers.get(id) !== script || targets.some((target) => target.id === id)) continue;
    startingWorkers.delete(id);
    stoppedWorker(script.parent, id, script.timestamp);
  }
}

function stoppedWorker(parent: At, requestId: string, timestamp: number): void {
  forward(parent, 'Network.loadingFailed', {
    requestId,
    timestamp,
    type: 'Script',
    canceled: true,
    errorText: 'Worker stopped while loading its script',
  });
}

function startWorker(parent: At, sessionId: string, requestId: string): void {
  const worker = { ...parent, sessionId };
  workerScripts.set(sessionId, { parent, requestId, timestamp: 0 });
  void Promise.all([send(worker, 'Network.enable'), send(worker, 'Runtime.runIfWaitingForDebugger')]).catch(() =>
    post(parent, 'Target.detachFromTarget', { sessionId }),
  );
}

function forward(source: At, method: string, params: object): void {
  if (source.tabId === undefined) return;
  if (isUsed(source.tabId)) certificates.hears(source.tabId, source.sessionId, method, params);
  if (method === 'Network.requestWillBeSent') requests.hears(source.tabId, params);
  const event = tell({
    on: 'cdp',
    tab: source.tabId as TabId,
    ...(source.sessionId ? { session: source.sessionId } : {}),
    method,
    params: params as JsonObject,
  });
  if (method === 'Page.javascriptDialogOpening') askedAt.set(source.tabId, event);
  if (method === 'Page.javascriptDialogClosed') askedAt.delete(source.tabId);
}

export function listen(adopted: (tab: number, opener: number) => void): void {
  chrome.debugger.onEvent.addListener((source, method, params: object = {}) => {
    if (source.tabId === undefined) return;
    const script = source.sessionId && workerScripts.get(source.sessionId);
    if (source.sessionId && script) {
      const { requestId, timestamp } = params as { requestId?: string; timestamp?: number };
      if (!requestId || requestId !== script.requestId) return;
      if (timestamp !== undefined) script.timestamp = timestamp;
      if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
        delete script.requestId;
        void post(script.parent, 'Target.detachFromTarget', { sessionId: source.sessionId });
      }
      return forward(script.parent, method, params);
    }
    if (method === 'Network.requestWillBeSent') {
      const { type, loaderId, requestId, timestamp } = params as Protocol.Network.RequestWillBeSentEvent;
      if (type === 'Script' && loaderId === '') void watchWorker(source, requestId, timestamp);
    }
    if (method === 'Network.responseReceivedExtraInfo') {
      const { requestId } = params as Protocol.Network.ResponseReceivedExtraInfoEvent;
      const worker = startingWorkers.get(requestId);
      if (worker && !worker.headers) {
        worker.headers = true;
        const tab = source.tabId;
        setTimeout(() => {
          if (startingWorkers.get(requestId) === worker) void checkWorkers(tab);
        }, 100);
      }
    }
    if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed')
      startingWorkers.delete((params as Protocol.Network.LoadingFinishedEvent).requestId);
    if (startingWorkers.size && method === 'Page.lifecycleEvent') void checkWorkers(source.tabId);
    if (method === 'Target.attachedToTarget') {
      const { targetInfo, sessionId, waitingForDebugger } = params as Protocol.Target.AttachedToTargetEvent;
      startingWorkers.delete(targetInfo.targetId);
      if (targetInfo.type === 'worker' && waitingForDebugger)
        return startWorker(source, sessionId, targetInfo.targetId);
      if (targetInfo.type === 'iframe') restoreInterception(source.tabId, sessionId);
    }
    if (method === 'Target.detachedFromTarget') {
      const { sessionId } = params as Protocol.Target.DetachedFromTargetEvent;
      const loading = workerScripts.get(sessionId);
      if (loading) {
        workerScripts.delete(sessionId);
        // terminate() during the download closes the worker without a loadingFailed event.
        if (loading.requestId) stoppedWorker(loading.parent, loading.requestId, loading.timestamp);
        return;
      }
      certificateSessions.get(source.tabId)?.delete(sessionId);
      certificates.detached(source.tabId, sessionId);
    }
    if (stops.hears(source.tabId, source.sessionId, method, params)) return;
    if (method === 'Fetch.requestPaused') {
      const ours = certificateSessions.get(source.tabId)?.has(source.sessionId ?? '') ?? false;
      if (certificates.paused(source.tabId, source, params, ours)) return;
    }
    forward(source, method, params);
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
  chrome.webNavigation.onCreatedNavigationTarget.addListener(({ tabId, sourceTabId, url }) => {
    if (!isUsed(sourceTabId) || onlyLeadsToApp(tabId, sourceTabId, url)) return;
    const adopting = adopt(tabId as TabId, sourceTabId as TabId, url);
    adopts.set(
      tabId,
      adopting.finally(() => adopts.delete(tabId)),
    );
    void adopting.then((done) => done && adopted(tabId, sourceTabId));
  });
}
