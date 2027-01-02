// The extension's service worker. See ARCHITECTURE.md: it connects tabs to the program and decides nothing.
import type { Hello, Json, JsonObject, Op, Ops } from '../src/shared/channel.ts';
import * as apps from './apps.ts';
import * as debug from './debug.ts';
import * as downloads from './downloads.ts';
import * as focus from './focus.ts';
import * as frames from './frames.ts';
import * as front from './front.ts';
import * as fullScreen from './full-screen.ts';
import * as port from './port.ts';
import * as requests from './requests.ts';
import * as serverPassword from './server-password.ts';
import { earlyPermissions } from './stops.ts';
import * as tabs from './tabs.ts';
import * as windows from './windows.ts';

/** Made once and kept: a profile can be renamed. */
async function profile(): Promise<string> {
  const { profile: known } = await chrome.storage.local.get<{ profile?: string }>('profile');
  if (known) return known;
  const made = crypto.randomUUID();
  await chrome.storage.local.set({ profile: made });
  return made;
}

async function hello(): Promise<Hello> {
  return {
    profile: await profile(),
    userAgent: navigator.userAgent,
    extension: chrome.runtime.id,
    version: chrome.runtime.getManifest().version,
    front: (await windows.windowInFront()) !== undefined,
  };
}

async function api({ name, args }: Ops['api']['give']): Promise<Json> {
  const path = name.split('.');
  const last = path.pop() ?? '';
  let owner: unknown = chrome;
  for (const step of path) owner = (owner as Record<string, unknown> | undefined)?.[step];
  const does = (owner as Record<string, unknown> | undefined)?.[last];
  if (typeof does !== 'function') throw Error(`The browser has no chrome.${name} for this extension.`);
  return (await does.apply(owner, args)) ?? null;
}

const STILL_BUSY_MS = 1_000;
async function closedParts({ tab, near, othersMs }: Ops['closedParts']['give']): Promise<boolean> {
  // No extension may look into an empty page that a script has filled. The debugger may.
  const all = closedIn({ tabId: tab, allFrames: true }).catch(() => true);
  const isQuick = await Promise.race([all, new Promise<undefined>((give) => setTimeout(give, othersMs))]);
  if (isQuick !== undefined) return isQuick;
  // A frame that hangs keeps the answer of all.
  const frames = (await chrome.webNavigation.getAllFrames({ tabId: tab })) ?? [];
  const site = siteOf(near);
  const those = frames.filter(({ url }) => siteOf(url) === site || /^(about|blob|data):/.test(url));
  const look = ({ frameId, url }: { readonly frameId: number; readonly url: string }): Promise<boolean> =>
    closedIn({ tabId: tab, frameIds: [frameId] }).catch(() => url === near);
  const own = Promise.all(those.filter(({ url }) => url === near).map(look));
  const others = Promise.all(those.filter(({ url }) => url !== near).map(look));
  if ((await own).includes(true)) return true;
  // The thread is free, so any other in it answers now too. The viewer of a PDF has an empty frame that now and then never
  // does.
  return Promise.race([
    others.then((found) => found.includes(true)),
    new Promise<true>((give) => setTimeout(give, STILL_BUSY_MS, true)),
  ]);
}
/** Frames of one site can share a thread. This takes some for one that are not, such as two under co.uk. */
const siteOf = (url: string): string | undefined =>
  /^https?:/.test(url) ? new URL(url).hostname.split('.').slice(-2).join('.') : undefined;

async function closedIn(target: chrome.scripting.InjectionTarget): Promise<boolean> {
  const found = await chrome.scripting.executeScript({
    target,
    injectImmediately: true,
    func: () => {
      const closedIn = (root: Document | ShadowRoot): boolean =>
        [...root.querySelectorAll('*')].some((element) => {
          const inside = element instanceof HTMLElement ? chrome.dom.openOrClosedShadowRoot(element) : null;
          return !!inside && (inside.mode === 'closed' || closedIn(inside));
        });
      return closedIn(document);
    },
  });
  return found.some(({ result }) => result);
}

const none = (work: Promise<unknown>): Promise<null> => work.then(() => null);

const ops: { readonly [O in Op]: (give: Ops[O]['give']) => Promise<Ops[O]['get']> } = {
  hello,
  begin: ({ same, isFrontKept }) => {
    front.start(isFrontKept);
    return none(same ? windows.markAgain().catch(() => {}) : windows.remember());
  },
  tabs: tabs.all,
  create: tabs.create,
  close: ({ tab }) => none(chrome.tabs.remove(tab)),
  attach: async (give) => {
    const target = await debug.attach(give);
    await front.allTold();
    return target;
  },
  detach: ({ tab }) => none(debug.detach(tab)),
  sync: () => none(front.allTold()),
  ready: async ({ tab }) => {
    await fullScreen.settled(tab);
    await debug.ready(tab);
    await front.checks(tab);
    return null;
  },
  persons: async ({ seen }) => {
    focus.isTold(seen);
    // The titles of others can have changed since they were told.
    await front.looks();
    return null;
  },
  reasons: ({ window }) => front.reasons(window),
  cdp: async (give) => {
    const { tab, params } = give;
    const run = (): Promise<object | undefined> => front.inputs(tab, params, () => debug.command(give));
    return ((await focus.pressing(tab, params, run)) ?? {}) as JsonObject;
  },
  api,
  closedParts,
  earlyPermissions: ({ tab }) => earlyPermissions(tab),
  reload: async () => {
    // The one on disk can be from before the browser was started again.
    await windows.remember();
    // after the reply is out
    setTimeout(() => chrome.runtime.reload(), 100);
    return null;
  },
};

debug.listen((tab, opener) => void windows.keepsApart(tab, opener).catch(() => {}));
frames.listen();
tabs.listen();
windows.listen();
focus.listen();
front.listen();
fullScreen.listen();
apps.listen();
downloads.listen();
serverPassword.listen();
requests.listen();

port.start((op, give) => {
  const work = ops[op] as ((give: JsonObject) => Promise<Json>) | undefined;
  return work ? work(give) : Promise.reject(Error(`This version of the extension does not know "${op}".`));
}, debug.detachAll);

// Wakes the worker after the browser has put it to sleep, which it does when no program is there.
void chrome.alarms.create('look', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => {
  port.connect();
  void windows.closeWhenEmpty();
});
chrome.runtime.onStartup.addListener(port.connect);
chrome.runtime.onInstalled.addListener(port.connect);
