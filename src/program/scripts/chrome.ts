// `chrome('tabs.group', …)`: any function that the browser gives an extension. Agents know tabs by our names, and the
// browser by its numbers, so names are changed on their way in and numbers on their way out.
import type { Json } from '../../shared/channel.ts';
import { withoutLogin } from '../../shared/login-in-address.ts';
import { parseName, placeIn } from '../../shared/names-in.ts';
import type { TabId } from '../../shared/names.ts';
import type { Browser } from '../browser.ts';
import { type KnowsPages, sayer } from '../of-tab.ts';
import { textOf } from './code.ts';

export interface Here {
  readonly at: string;
  readonly labels: readonly string[];
}

/** A tab of this browser, and whether its name says so. One of another browser is none: it is not taken for one of here. */
function read(name: string, here: Here): { readonly tab: TabId; readonly saysWhere: boolean } | undefined {
  const [machine = '', browser, ...ofSeveral] = here.at.split('/');
  const target = parseName(name, [machine]);
  if (target?.is !== 'tab') return undefined;
  const { tab, place } = target;
  if (placeIn(place) === '') return { tab, saysWhere: false };
  const profile = place.profile?.toLowerCase();
  const isIts = profile === undefined ? !ofSeveral.length : here.labels.some((one) => one.toLowerCase() === profile);
  return place.machine && place.browser === browser && isIts ? { tab, saysWhere: true } : undefined;
}

export function tabIn(name: unknown, here: Here): TabId | undefined {
  if (typeof name === 'number') return Number.isInteger(name) ? (name as TabId) : undefined;
  return read(textOf(name), here)?.tab;
}

/** Full names of this browser's tabs, wherever they are in what an agent gives. A number in a text can be anything. */
function numbered(value: unknown, here: Here): Json {
  if (typeof value === 'string') {
    const named = read(value, here);
    return named?.saysWhere ? named.tab : value;
  }
  if (Array.isArray(value)) return value.map((one) => numbered(one, here));
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(
      Object.entries(value).flatMap(([key, one]) => (one === undefined ? [] : [[key, numbered(one, here)]])),
    );
  return typeof value === 'number' || typeof value === 'boolean' ? value : null;
}

const TAB = /^(tabId|openerTabId|addedTabId|removedTabId)$/;

const OF_PAGE = /^(url|pendingUrl|finalUrl|referrer|title|fav[iI]conUrl|filename|thumbnail|urlForThumbnail)$/;
/** What Vivaldi notes of a tab, as a text: also which page its small picture shows, which can be one from before. */
const NOTED = 'vivExtData';
const siteOf = (address: string): string => {
  if (!URL.canParse(address)) return '';
  const { origin, protocol } = new URL(address);
  return origin === 'null' ? protocol : `${origin}/`;
};
/** Something that the debugger can connect to. It can be a frame, and in which tab that is the browser does not say. */
const isFrame = (value: object): boolean => 'attached' in value && 'type' in value && value.type === 'other';

/** The tab that a call is about: what comes back does not always say it, such as the frames of a tab. */
function askedOf(args: readonly Json[]): TabId | undefined {
  for (const one of args)
    if (typeof one === 'object' && one !== null && 'tabId' in one && typeof one['tabId'] === 'number')
      return one['tabId'] as TabId;
  return undefined;
}

export function tabsIn(args: readonly unknown[], here: Here): readonly TabId[] {
  const find = (value: Json): TabId[] =>
    typeof value !== 'object' || value === null
      ? []
      : Object.entries(value).flatMap(([key, one]) =>
          key === 'tabId' && typeof one === 'number' ? [one as TabId] : find(one),
        );
  return find(args.map((one) => numbered(one, here)));
}

/**
 * Tabs are the numbers that the browser calls so, and the `id` of what looks like a tab. Of their pages it says what
 * tabs() does. `of`: the tab of whatever names none. What is about no tab, such as the history, can be about a page that a
 * tab marked secret has shown: then only its site is said.
 */
function named(value: unknown, at: string, knows: KnowsPages, of?: TabId): unknown {
  if (Array.isArray(value)) return value.map((one: unknown) => named(one, at, knows, of));
  if (typeof value !== 'object' || value === null) return value;
  const isTab = 'windowId' in value && 'index' in value;
  const tab = isTab && 'id' in value ? value.id : 'tabId' in value ? value.tabId : of;
  const given = Object.entries(value);
  const ofSecret = ([key, one]: readonly [string, unknown]): boolean =>
    OF_PAGE.test(key) && typeof one === 'string' && knows.isSecretPage(one);
  const isNamed = typeof tab === 'number';
  const isSecret = isNamed ? knows.isSecret(tab as TabId) : given.some(ofSecret);
  const say = isNamed ? sayer(knows, tab as TabId) : isSecret || isFrame(value) ? undefined : withoutLogin;
  const all = given.filter(([key]) => say || !OF_PAGE.test(key));
  return Object.fromEntries([
    ...(isSecret ? [['secret', true]] : []),
    ...(!say && !isNamed && 'url' in value ? [['url', siteOf(String(value.url))]] : []),
    ...all.map(([key, one]) => {
      if (say && typeof one === 'string' && OF_PAGE.test(key)) return [key, say(one)];
      if (typeof one === 'number' && one >= 0 && (TAB.test(key) || (isTab && key === 'id')))
        return [key, `${at}:${one}`];
      if (key === 'tabIds' && Array.isArray(one)) return [key, one.map((id) => `${at}:${id}`)];
      if (key === NOTED && typeof one === 'string' && one !== '')
        return [key, JSON.stringify(named(JSON.parse(one), at, knows, isNamed ? (tab as TabId) : of))];
      return [key, named(one, at, knows, of)];
    }),
  ]);
}

export async function callBrowser(
  around: KnowsPages & { readonly browser: Browser },
  here: Here,
  name: string,
  args: readonly unknown[],
): Promise<unknown> {
  const full = name.replace(/^chrome\./, '');
  const given = args.map((one) => numbered(one, here));
  return named(await around.browser.call('api', { name: full, args: given }), here.at, around, askedOf(given));
}
