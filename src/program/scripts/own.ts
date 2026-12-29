// What a script holds of Playwright, put together. Whatever differs from Playwright does so because there is only the
// person's own browser, and all scripts share it.
import type { Frame, Page } from 'playwright-core';
import type { Became } from '../../shared/facts/job.ts';
import type { TabId } from '../../shared/names.ts';
import type { Browser } from '../browser.ts';
import { forgetHandedOver, forgetSockets, goneFrom } from '../relay/given.ts';
import { contextOf, forgetRoutes, kindOf, pageAround, until } from '../relay/inside.ts';
import { isInput, meaningOf } from './calls.ts';
import { textOf, withLine } from './code.ts';
import { ENDED, mayAfterEnd } from './ended.ts';
import type { Listeners } from './listeners.ts';
import { Membrane } from './membrane.ts';
import type { Call, Method } from './membrane.ts';
import { own, ownMethods, refuse } from './own-methods.ts';
import type { Listener } from './own-methods.ts';
import type { Script, Started } from './script.ts';
import type { Undo } from './setups.ts';
import { typedIn, withoutTyped } from './typed.ts';
import { called, meansOf, watched } from './watched.ts';

export interface Hands {
  readonly browser: Browser;
  readonly listeners: Listeners;
  isOf(script: Script, tab: TabId): boolean;
  newTab(script: Script): Promise<Page>;
  closeTab(script: Script, tab: TabId): Promise<void>;
  /**
   * Asks something of a page, until it is certain that this leads to nothing, or until `ends`. `loads`: it brings another
   * page into the tab. `reads`: it needs an answer of the page now.
   */
  ask<T>(ends: AbortSignal, page: Page, does: 'loads' | 'reads' | 'other', run: () => T): T;
  act<T>(script: Script, page: Page, run: () => Promise<T>): Promise<T>;
  /** Resolves when it is known what password fields in these frames hold. Fails if they do not say. */
  learn(frames: readonly Frame[]): Promise<void>;
  runs<T>(script: Script, page: Page, run: () => Promise<T>): Promise<T>;
  hasRead(script: Script, page: Page, what: string): void;
  leaves(page: Page): () => void;
  answer(tab: TabId, yes: boolean, text?: string): Promise<void>;
}

/** Playwright's own time for these. Actions give up earlier here, but what a page is waited for may take longer. */
const WAIT = 30_000;
const WAITS = /^waitFor(Event|Response|Request|WebSocket|Function)$/;
const SETS_UP = /^(route|routeWebSocket|routeFromHAR|addInitScript|exposeFunction|exposeBinding)$/;
const ROUTES = /^(un)?route/;

/** They can hand functions of the script to the page, with `exposeFunctions`. */
const HANDS_OVER = /^evaluate(Handle)?$/;

/** Nobody can call these off. */
const GOES_ON = /^(close|newPage)$/;
/** With these Playwright itself asks a server for something. */
const SENDS = /^(post|put|patch|delete|fetch)$/;

const INSTEAD: Readonly<Record<string, string>> = {
  'Browser.newContext':
    "There is only the person's own browser here. For another tab use open(url). For viewport size use page.setViewportSize(). A private window requires permission for the extension in Incognito.",
  'Browser.newPage': "There is only the person's own browser here. For another tab use open(url).",
  'BrowserType.launch': "There is only the person's own browser here. For another tab use open(url).",
  'BrowserContext.grantPermissions':
    "Playwright would do it for the whole browser until it closes. For one site: chrome('contentSettings.location.set', {primaryPattern: 'https://example.com/*', setting: 'allow'}).",
  'BrowserContext.setStorageState':
    'It would first remove all cookies of the person and what sites keep in this browser. For one site: context.addCookies(), and page.evaluate() for its localStorage.',
  'Browser.bind': 'It would open the browser of the person to other programs.',
  'Page.pickLocator':
    "It would put a tool of Playwright's into every tab and wait for a person to click. Use look(page), and page.locator('aria-ref=e14').",
};
const FOR_ALL: Readonly<Record<string, string>> = {
  Tracing:
    "It would record what all scripts do, their passwords too. For your own tabs: page.on('request'), page.on('response') and page.screenshot().",
  Debugger: 'It would make all scripts wait.',
  Credentials: 'It would put passkeys of its own in the place of those of the person, in every tab.',
};
export function membraneFor(script: Script, hands: Hands): Membrane {
  const { browser, listeners } = hands;
  const { setups } = script;
  const tabOf = (value: object): TabId | undefined => {
    const page = pageAround(value);
    return page && browser.tabOf(page);
  };
  const isMine = (value: unknown): boolean => {
    const tab = typeof value === 'object' && value !== null ? tabOf(value) : undefined;
    return tab !== undefined && hands.isOf(script, tab);
  };

  const listen =
    (once: boolean): Method =>
    (real, [event, run]) => {
      listeners.add(script, real, textOf(event), run as Listener, once);
      return real;
    };
  const silence: Method = (real, [event, run]) => {
    listeners.remove(script, real, textOf(event), run);
    return real;
  };
  const anyKind: Readonly<Record<string, Method>> = {
    on: listen(false),
    addListener: listen(false),
    prependListener: listen(false),
    once: listen(true),
    prependOnceListener: listen(true),
    off: silence,
    removeListener: silence,
    removeAllListeners: (real, [event]) => {
      listeners.removeAll(script, real, event === undefined ? undefined : textOf(event));
      return real;
    },
    emit: () => {
      throw new Error('Events come only from the browser here: all scripts would hear this one.');
    },
  };

  const methods = ownMethods(script, hands, tabOf, isMine);

  const inEachTab =
    (name: string): Method =>
    async (_, given) => {
      if (name === 'routeFromHAR') mustNotRecord(given[1]);
      const key = [name, ...given];
      await setups.everywhere(key, async (page) => {
        const made = await own(ROUTES.test(name) ? contextOf(page) : page, name)(...given);
        return takesBack(page, made);
      });
      const dispose = (): Promise<void> => setups.notAnyMore(key);
      return { dispose, [Symbol.asyncDispose]: dispose };
    };

  const wait =
    (name: string): Method =>
    async (real, given) => {
      const at = name === 'waitForFunction' ? 2 : 1;
      const event = textOf(given[0]);
      const options = optionsOf(given[at]);
      if (real === browser.context) {
        const { predicate } = options;
        options.predicate = async (value: unknown) =>
          isMine(value) && (typeof predicate !== 'function' || (await (predicate as Listener)(value)));
      }
      const ofAll = real === browser.context ? (script.timeout ?? WAIT) : undefined;
      const limit = ofAll ?? (script.ownTimeout ? undefined : WAIT);
      const { signal } = options;
      const more = {
        ...(limit !== undefined && { timeout: limit }),
        ...options,
        signal: signal instanceof AbortSignal ? AbortSignal.any([signal, script.done]) : script.done,
      };
      const done = name === 'waitForEvent' ? listeners.wait(script, real, event) : undefined;
      try {
        const args = Array.from({ length: at }, (_, i) => given[i]);
        return await own(real, name)(...args, more);
      } finally {
        done?.();
      }
    };

  /** Undefined for what only waits or reads. If the script ends before that, nothing is lost. Of code nobody knows it. */
  const startedBy = (call: Call, asked: Error, page: Page | undefined): Started | undefined => {
    const { real, name } = call;
    const kind = kindOf(real) ?? '';
    const goesOn = GOES_ON.test(name);
    const sends = kind === 'APIRequestContext' && SENDS.test(name);
    const isCode = meaningOf(kind, name) === 'runs code' && name !== 'waitForFunction';
    if (!goesOn && !sends && !isCode && !/^(acts|leaves)$/.test(meansOf(call) ?? '')) return undefined;
    const tab = page && browser.tabOf(page);
    const before = tab !== undefined && isInput(name) ? browser.inputSent(tab) : undefined;
    const became = (): Became => {
      if (goesOn) return 'goes on';
      if (meaningOf(kind, name) === 'runs code') return 'in the page';
      return before !== undefined && tab !== undefined && browser.inputSent(tab) === before ? 'nothing' : 'unknown';
    };
    const of = kind.replace(/^Browser/, '').replace('APIRequestContext', 'context.request');
    return { call: `${of.charAt(0).toLowerCase()}${of.slice(1)}.${name}`, asked, tab, became };
  };

  return new Membrane({
    method: (kind, name) => {
      const known = methods[`${kind}.${name}`];
      if (known) return known;
      const instead = INSTEAD[`${kind}.${name}`] ?? (anyKind[name] ? undefined : FOR_ALL[kind]);
      if (instead !== undefined)
        return async () => {
          throw new Error(instead);
        };
      if (kind === 'Clock') return () => refuse('clock');
      if (WAITS.test(name) && kind !== 'Locator') return wait(name);
      if (kind === 'BrowserContext' && SETS_UP.test(name)) return inEachTab(name);
      if (kind === 'BrowserContext' && ROUTES.test(name))
        return (_, given) =>
          setups.everywhere([name], async (page) => {
            await own(contextOf(page), name)(...given);
            return undefined;
          });
      if (kind === 'Page' && SETS_UP.test(name))
        return async (real, given) => {
          const page = real as Page;
          if (name === 'routeFromHAR') mustNotRecord(given[1]);
          const made = await own(page, name)(...given);
          setups.note(page, [name], takesBack(page, made));
          return made;
        };
      if (HANDS_OVER.test(name))
        return (real, given) => {
          const page = pageAround(real);
          if (page && optionsOf(given[2])['exposeFunctions'])
            setups.note(page, 'handed over', () => forgetHandedOver(page));
          return own(real, name)(...given);
        };
      return anyKind[name];
    },
    call: (about, run) => {
      script.stopped.throwIfAborted();
      const records = mayAfterEnd(about);
      if (script.over && !records) return Promise.reject(new Error(ENDED));
      const asked = new Error();
      const page = about.name === 'close' ? undefined : pageAround(about.real);
      if (page) script.uses(page);
      const typed = typedIn(about);
      if (typed !== undefined) script.typed.add(typed);
      const started = startedBy(about, asked, page);
      const ends = records || GOES_ON.test(about.name) ? script.stopped : script.done;
      const means = meansOf(about);
      const loads = means === 'leaves' && about.name !== 'setContent';
      const ask = (): unknown => watched(script, hands, about, run);
      const made = page
        ? hands.ask(ends, page, loads ? 'loads' : means === 'reads' ? means : 'other', ask)
        : until(ends, ask);
      if (!(made instanceof Promise)) return made;
      const settled = withLine(
        typed === undefined ? made : made.catch((error: unknown) => Promise.reject(withoutTyped(error, about, typed))),
        asked,
      );
      if (page) settled.catch(() => script.uses(page));
      return script.goesOn(settled, started);
    },
    callback: (about, run) => called(script, about, run),
  });
}

function optionsOf(given: unknown): Record<string, unknown> {
  if (typeof given === 'function') return { predicate: given };
  return typeof given === 'object' && given !== null ? { ...given } : {};
}

function mustNotRecord(options: unknown): void {
  if (optionsOf(options)['update'])
    throw new Error(
      "Playwright would write that file only when the browser closes. To keep what a server says: page.on('response'), and fs.",
    );
}

/** Most of what sets something up gives an object that takes it back. Two kinds of routes do not. */
const takesBack = (page: Page, made: unknown): Undo =>
  typeof made === 'object' && made !== null && 'dispose' in made && typeof made.dispose === 'function'
    ? async () => {
        await own(made, 'dispose')();
        await goneFrom(page);
      }
    : async () => {
        await forgetRoutes(page);
        await forgetSockets(page);
      };
