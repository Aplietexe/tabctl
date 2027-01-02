// Everything the extension says is checked here before anything else sees it.
import type {
  BrowserEvent,
  BrowserTab,
  Hello,
  Json,
  JsonObject,
  LastInput,
  Op,
  Ops,
  ToProgram,
} from '../shared/channel.ts';
import type { TabId } from '../shared/names.ts';

export const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Fields of messages of the debugging protocol. What is missing or of another kind counts as empty. */
export const objectIn = (from: JsonObject, name: string): JsonObject => {
  const value = from[name];
  return isObject(value) ? value : {};
};
export const textIn = (from: JsonObject, name: string): string => {
  const value = from[name];
  return typeof value === 'string' ? value : '';
};

type Kind = 'number' | 'number?' | 'string' | 'string?' | 'boolean' | 'object' | 'windows' | 'places' | 'input?';
const fits = (value: Json, fields: Readonly<Record<string, Kind>>): value is JsonObject =>
  isObject(value) &&
  Object.entries(fields).every(([name, kind]) => {
    const field = value[name];
    if (kind === 'string?' || kind === 'number?') return field === null || typeof field === kind.slice(0, -1);
    if (kind === 'windows') return Array.isArray(field) && field.every((window: Json) => fits(window, SEEN_WINDOW));
    if (kind === 'places') return Array.isArray(field) && field.every((place: Json) => fits(place, SEEN_IN));
    if (kind === 'input?') return field === null || (field !== undefined && fits(field, LAST_INPUT));
    return kind === 'object' ? isObject(field) : typeof field === kind;
  });

const SEEN_WINDOW = {
  window: 'number',
  title: 'string',
  use: 'string?',
  isOurs: 'boolean',
  lastAt: 'number',
  isLast: 'boolean',
  doubtedAt: 'number',
  isAsking: 'boolean',
} as const;
const SEEN_IN = { window: 'number', until: 'number?' } as const;
const LAST_INPUT = { since: 'number?', seenIn: 'places' } as const;
const CAUSE = { window: 'number', of: 'string', at: 'number', last: 'input?' } as const;
const EVENTS: { readonly [K in BrowserEvent['on']]: Readonly<Record<string, Kind>> } = {
  cdp: { tab: 'number', method: 'string', params: 'object' },
  detached: { tab: 'number', why: 'string' },
  popup: { tab: 'number', opener: 'number', url: 'string', attached: 'boolean' },
  appeared: { tab: 'number', url: 'string', agents: 'boolean' },
  address: { tab: 'number', url: 'string' },
  removed: { tab: 'number' },
  password: { tab: 'number', text: 'string' },
  page: { tab: 'number', says: 'string' },
  toApp: { tab: 'number', url: 'string' },
  asks: { tab: 'number', what: 'string', refused: 'boolean' },
  refused: { tab: 'number', url: 'string', error: 'string' },
  asksPassword: { tab: 'number', url: 'string', proxy: 'string?' },
  came: { tab: 'number', method: 'string', url: 'string' },
  front: {},
  uses: { windows: 'windows' },
  newWindow: { isPopup: 'boolean', isOurs: 'boolean', ...CAUSE },
  caused: CAUSE,
  download: { item: 'object', created: 'boolean' },
};

const isEvent = (value: Json | undefined): value is BrowserEvent & JsonObject =>
  isObject(value) &&
  typeof value['on'] === 'string' &&
  Object.hasOwn(EVENTS, value['on']) &&
  fits(value, EVENTS[value['on'] as BrowserEvent['on']]) &&
  ['undefined', 'string'].includes(typeof value['session']);

export function toProgram(value: Json): ToProgram | null {
  if (!isObject(value)) return null;
  const { ping, event, is, reply, error, result = null } = value;
  if (typeof ping === 'number') return { ping };
  if (typeof event === 'number' && isEvent(is)) return { event, is };
  if (typeof reply !== 'number') return null;
  return typeof error === 'string' ? { reply, error } : { reply, result };
}

const HELLO = {
  profile: 'string',
  userAgent: 'string',
  extension: 'string',
  version: 'string',
  front: 'boolean',
} as const;
const TAB = {
  id: 'number',
  windowId: 'number',
  url: 'string',
  title: 'string',
  active: 'boolean',
  complete: 'boolean',
  asleep: 'boolean',
  agents: 'boolean',
};

class Unexpected extends Error {}
const expect = (value: Json, fields: Readonly<Record<string, string>>): JsonObject => {
  if (fits(value, fields as Readonly<Record<string, Kind>>)) return value;
  throw new Unexpected('The extension answered something else than it was asked.');
};
const nothing = (): null => null;
const anything = (value: Json): Json => value;
const bool = (value: Json): boolean => value === true;

export const RESULTS: { readonly [O in Op]: (value: Json) => Ops[O]['get'] } = {
  hello: (value) => expect(value, HELLO) as unknown as Hello,
  tabs: (value) => (Array.isArray(value) ? value : []).map((tab: Json) => expect(tab, TAB) as unknown as BrowserTab),
  create: (value) => expect(value, { tab: 'number' }) as unknown as { tab: TabId },
  attach: (value) => ({ target: textIn(expect(value, { target: 'string' }), 'target') }),
  cdp: (value) => expect(value, {}),
  api: anything,
  closedParts: bool,
  earlyPermissions: (value) =>
    Array.isArray(value) ? value.filter((item: Json) => item === 'clipboard' || item === 'media') : [],
  begin: nothing,
  close: nothing,
  detach: nothing,
  ready: nothing,
  persons: nothing,
  reasons: (value) => (value === null ? null : (expect(value, LAST_INPUT) as unknown as LastInput)),
  sync: nothing,
  reload: nothing,
};
