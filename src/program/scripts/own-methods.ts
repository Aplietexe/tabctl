// The functions of Playwright that do something else here, because all scripts share the person's own browser.
import type { BrowserContext, Page, Request } from 'playwright-core';
import type { SharedByAll } from '../../shared/facts/job.ts';
import type { TabId } from '../../shared/names.ts';
import { contextOf, forgetSize } from '../relay/inside.ts';
import { textOf } from './code.ts';
import type { Method } from './membrane.ts';
import type { Hands } from './own.ts';
import { Told } from './script.ts';
import type { Script } from './script.ts';
import type { Undo } from './setups.ts';

const NO_MEDIA = { media: null, colorScheme: null, reducedMotion: null, forcedColors: null, contrast: null } as const;
/** Commands that change every tab whose page runs in the same process. */
const OF_THE_PROCESS: Readonly<Record<string, SharedByAll>> = {
  'Emulation.setTimezoneOverride': 'time zone',
  'Emulation.setLocaleOverride': 'language',
  'Emulation.setCPUThrottlingRate': 'speed',
  'Network.emulateNetworkConditions': 'network',
};

const REQUESTS = ['fetch', 'get', 'head', 'post', 'put', 'patch', 'delete'] as const;
type Headers = Readonly<Record<string, string>>;
/** A name in the second one wins, however it is written. */
function added(all: Headers, own: Headers): Headers {
  const names = new Set(Object.keys(own).map((name) => name.toLowerCase()));
  return { ...Object.fromEntries(Object.entries(all).filter(([name]) => !names.has(name.toLowerCase()))), ...own };
}

type Real = (this: object, ...given: unknown[]) => unknown;
export type Listener = (...given: unknown[]) => unknown;
export const own = (real: object, name: string): Listener => (Reflect.get(real, name) as Real).bind(real);

/** Refuses what would reach beyond the tabs of this script, and says what to do instead. As Playwright, through the promise. */
export const refuse = async (what: SharedByAll): Promise<never> => {
  throw new Told([{ about: 'job', is: 'shared by all tabs', what }]);
};

export function ownMethods(
  script: Script,
  hands: Hands,
  tabOf: (value: object) => TabId | undefined,
  isMine: (value: unknown) => boolean,
): Readonly<Record<string, Method>> {
  const { setups } = script;
  let toldOffline = false;
  let toldBackground = false;
  let forAll: Headers = {};
  const forPage = new WeakMap<Page, Headers>();
  const setHeaders = async (page: Page): Promise<Undo> => {
    await page.setExtraHTTPHeaders(added(forAll, forPage.get(page) ?? {}));
    return () => page.setExtraHTTPHeaders({});
  };
  const limitAll = (name: string, ms: unknown): void =>
    void setups.everywhere(name, async (page) => {
      own(contextOf(page), name)(ms);
      return () => own(contextOf(page), name)(undefined);
    });
  /** Requests without a page know what was given to the context. Here only this does. */
  const request =
    (name: string): Method =>
    (real, [what, given]) => {
      const options = given as { readonly headers?: Headers } | undefined;
      const asked = typeof what === 'object' && what !== null ? (what as Request).headers() : {};
      return own(real, name)(what, {
        ...(script.timeout !== undefined && { timeout: script.timeout }),
        ...options,
        headers: added(forAll, options?.headers ?? asked),
      });
    };
  return {
    'Page.close': async (real) => {
      const tab = tabOf(real);
      if (tab !== undefined) await hands.closeTab(script, tab);
    },
    'Page.bringToFront': async () => {
      if (!toldBackground) script.tell({ about: 'job', is: 'background' });
      toldBackground = true;
    },
    // It can be one that another script uses.
    'Page.opener': async (real) => {
      const opener = await (real as Page).opener();
      return isMine(opener) ? opener : null;
    },
    'Page.setViewportSize': async (real, [size]) => {
      const page = real as Page;
      setups.note(page, 'size', () => forgetSize(page));
      await page.setViewportSize(size as { width: number; height: number });
    },
    'Page.emulateMedia': async (real, [media]) => {
      const page = real as Page;
      setups.note(page, 'media', () => page.emulateMedia(NO_MEDIA));
      await page.emulateMedia(media as object);
    },
    'Page.setExtraHTTPHeaders': async (real, [headers]) => {
      const page = real as Page;
      forPage.set(page, headers as Headers);
      setups.note(page, 'headers', await setHeaders(page));
    },
    'Page.setDefaultTimeout': (real, [ms]) => {
      const page = real as Page;
      script.ownTimeout = true;
      setups.note(page, 'timeout', () => own(page, 'setDefaultTimeout')(undefined));
      page.setDefaultTimeout(Number(ms));
    },
    'Page.setDefaultNavigationTimeout': (real, [ms]) => {
      const page = real as Page;
      setups.note(page, 'navigation timeout', () => own(page, 'setDefaultNavigationTimeout')(undefined));
      page.setDefaultNavigationTimeout(Number(ms));
    },
    'Page.addLocatorHandler': async (real, given) => {
      const page = real as Page;
      setups.note(page, given[0], () => own(page, 'removeLocatorHandler')(given[0]));
      await own(page, 'addLocatorHandler')(...given);
    },

    'BrowserContext.newPage': () => hands.newTab(script),
    'BrowserContext.pages': (real) => (real as BrowserContext).pages().filter(isMine),
    'BrowserContext.close': async () => {},
    'APIRequestContext.dispose': async () => {},
    ...Object.fromEntries(REQUESTS.map((name) => [`APIRequestContext.${name}`, request(name)])),
    'BrowserContext.setExtraHTTPHeaders': (_, [headers]) => {
      forAll = headers as Headers;
      return setups.everywhere('headers', setHeaders);
    },
    'BrowserContext.setOffline': (_, [offline]) => {
      if (offline === true && !toldOffline) script.tell({ about: 'job', is: 'says online' });
      toldOffline ||= offline === true;
      return setups.everywhere('offline', async (page) => {
        await setOffline(page, offline === true);
        return () => setOffline(page, false);
      });
    },
    'CDPSession.send': (real, given) => {
      const what = OF_THE_PROCESS[textOf(given[0])];
      return what ? refuse(what) : own(real, 'send')(...given);
    },
    'BrowserContext.setGeolocation': (_, [place]) =>
      setups.everywhere('place', async (page) => {
        await send(page, 'Emulation.setGeolocationOverride', { accuracy: 0, ...(place as object | null) });
        return () => send(page, 'Emulation.clearGeolocationOverride', {});
      }),
    'BrowserContext.setDefaultTimeout': (_, [ms]) => {
      script.ownTimeout = true;
      script.timeout = Number(ms);
      limitAll('setDefaultTimeout', script.timeout);
    },
    'BrowserContext.setDefaultNavigationTimeout': (_, [ms]) => limitAll('setDefaultNavigationTimeout', Number(ms)),
    'BrowserContext.setHTTPCredentials': () => refuse('password'),
    'BrowserContext.clearPermissions': async () => {},
    'Browser.close': async () => {},
    'Browser.contexts': () => [hands.browser.context],

    // The core has to know who answered.
    'Dialog.accept': async (real, [text]) =>
      hands.answer(hands.browser.takeDialog(real), true, text === undefined ? undefined : textOf(text)),
    'Dialog.dismiss': async (real) => hands.answer(hands.browser.takeDialog(real), false),
  };
}

async function send(page: Page, method: string, params: object): Promise<void> {
  const session = await page.context().newCDPSession(page);
  try {
    // The names of commands are types there, and this one is given as text.
    await (session.send as (method: string, params: object) => Promise<unknown>).call(session, method, params);
  } finally {
    await session.detach();
  }
}

/**
 * By rule, for this tab. The older command does it for the whole process of the page: `navigator.onLine` changes there in
 * every tab, also in those of the person.
 */
const OFFLINE = { urlPattern: '', offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 };
const setOffline = (page: Page, offline: boolean): Promise<void> =>
  send(page, 'Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: offline ? [OFFLINE] : [] });
