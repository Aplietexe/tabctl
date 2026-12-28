// What outlives the program: the agents' tabs, the names that no longer have one, and which tabs are secret.
// Of the person's tabs only the mark is kept, never an address.
import { appeared } from './tabs-arrive.ts';
import { SECOND, type TabId, type Time } from './names.ts';
import { restoredAddress, whereItWas } from './tabs-secret.ts';
import { wakeAt } from './tabs-time.ts';
import { begin } from './tabs-turn.ts';
import { blank } from './tabs-use.ts';
import type { BrowserRun, Gone, Idle, Next, PageAddress, Tab, TabOrder, Tabs } from './tabs.ts';

/** `since`: the last use. Missing while a script had the tab. */
type SavedTab =
  | (PageAddress & {
      readonly tab: TabId;
      readonly idle: Idle;
      readonly since?: Time;
      readonly secret: boolean;
      /** It was about to be closed, and for this. */
      readonly closing?: 'idle' | 'script';
    })
  | { readonly tab: TabId; readonly secret: true };
type SavedGone = PageAddress & {
  readonly gone: TabId;
  readonly at: Time;
  readonly before?: true;
} & (
    | { readonly by: 'script' | 'person' }
    | {
        readonly because: 'idle' | 'restart';
        readonly idle: Idle;
        readonly secret: boolean;
        readonly now?: TabId;
        /** tabctl opened that one. The browser may still bring back a copy. */
        readonly made?: true;
        readonly by?: undefined;
      }
  );
export type Saved = SavedTab | SavedGone | BrowserRun;

const timed = (at: Time, before = false): Pick<Gone, 'at' | 'before'> => (before ? { at, before } : { at });
const lineOfTab = (tab: TabId, { of, address, pageKey, idle, user, secret, closing }: Tab): Saved | undefined => {
  if (of === 'person') return secret ? { tab, secret } : undefined;
  const since = user.is === 'nobody' ? { since: user.since } : {};
  return {
    tab,
    address,
    idle,
    secret,
    ...(secret && pageKey && { pageKey }),
    ...since,
    ...(closing ? { closing: closing.by } : {}),
  };
};
const lineOfGone = (gone: TabId, one: Gone): Saved | undefined => {
  const { of, address, at: when, how, before } = one;
  if (of === 'person') return undefined;
  const at = timed(when, before);
  if (how.is === 'closed') return { gone, address: whereItWas(one), ...at, by: how.by };
  const { because, idle, next } = how;
  const { secret, pageKey } = one;
  const now = next.is === 'opened' ? { now: next.tab } : {};
  const made = next.is === 'opened' && next.by === 'tabctl' ? ({ made: true } as const) : {};
  return { gone, address, ...at, because, idle, secret, ...(secret && pageKey && { pageKey }), ...now, ...made };
};

/** Of several with the same number the last one is the newest. */
const saved = ({ browser, open, gone, again }: Pick<Tabs, 'browser' | Kept>): Saved[] =>
  [
    browser,
    ...[...again, ...gone].map(([id, one]) => lineOfGone(id, one)),
    ...[...open].map(([id, tab]) => lineOfTab(id, tab)),
  ].filter((line) => line !== undefined);
type Kept = 'open' | 'gone' | 'again';

/** One entry on each line, so that a file cut short loses only its last one. `forDisk`: an address without secrets. */
export const write = (state: Tabs, forDisk = (address: string): string => address): string =>
  `[\n${saved(state)
    .map((line) => JSON.stringify('address' in line ? { ...line, address: forDisk(line.address) } : line))
    .join(',\n')}\n]\n`;

/** Would another file be written? Most events touch one tab, so only what was replaced is compared. */
export const needsSaving = (before: Tabs, after: Pick<Tabs, Kept>): boolean =>
  differs(before.open, after.open, lineOfTab) ||
  differs(before.gone, after.gone, lineOfGone) ||
  differs(before.again, after.again, lineOfGone);

function differs<T>(
  before: ReadonlyMap<TabId, T>,
  after: ReadonlyMap<TabId, T>,
  line: (id: TabId, value: T) => Saved | undefined,
): boolean {
  const text = (id: TabId, value: T | undefined) => value && JSON.stringify(line(id, value));
  return [...new Set([...before.keys(), ...after.keys()])].some((id) => {
    const [was, is] = [before.get(id), after.get(id)];
    return was !== is && text(id, was) !== text(id, is);
  });
}

/** From whatever is in the file. What cannot be read is left out. */
export function read(text: unknown): readonly Saved[] {
  if (typeof text !== 'string') return [];
  return text.split('\n').flatMap((line) => {
    const one = entry(parsed(line.replace(/,$/, '')));
    return one ? [one] : [];
  });
}

function parsed(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
}

function entry(x: unknown): Saved | undefined {
  if (typeof x !== 'object' || x === null) return undefined;
  const {
    pid,
    began,
    tab,
    gone,
    address,
    idle,
    since,
    closing,
    at: when,
    by,
    because,
    now,
    made,
    secret,
    pageKey,
    before,
  } = x as Record<string, unknown>;
  if (isTime(pid) && isTime(began)) return { pid, began };
  if (isTab(tab) && typeof address !== 'string') return secret === true ? { tab, secret } : undefined;
  if (typeof address !== 'string') return undefined;
  const key = secret === true && typeof pageKey === 'string' && /^[\w-]{20}$/.test(pageKey) ? { pageKey } : {};
  if (isTab(tab) && isIdle(idle)) {
    const why = closing === 'idle' || closing === 'script' ? ({ closing } as const) : {};
    return { tab, address, ...key, idle, secret: secret === true, ...(isTime(since) ? { since } : {}), ...why };
  }
  if (!isTab(gone) || !isTime(when)) return undefined;
  const at = timed(when, before === true);
  if (by === 'script' || by === 'person') return { gone, address, ...at, by };
  if ((because !== 'idle' && because !== 'restart') || !isIdle(idle)) return undefined;
  const next = isTab(now) ? { now, ...(made === true ? { made } : {}) } : {};
  return { gone, address, ...key, ...at, because, idle, secret: secret === true, ...next };
}
const isTab = (x: unknown): x is TabId => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const isTime = (x: unknown): x is Time => typeof x === 'number' && Number.isFinite(x);
const isIdle = (x: unknown): x is Idle => x === 'never' || (isTime(x) && x >= 0);

export interface SeenTab extends PageAddress {
  readonly tab: TabId;
  /** In the agents' window. */
  readonly agents: boolean;
}

/** Systems round the time to seconds, and some count from their own idea of when the computer started. */
const ROUGHLY = 3 * SECOND;
const isSame = (a: BrowserRun, b: BrowserRun) => a.pid === b.pid && Math.abs(a.began - b.began) <= ROUGHLY;

/** Is it still the browser that the last program was in? Undefined if that is not known. */
export function sameBrowser(lines: readonly Saved[], browser: BrowserRun | undefined): boolean | undefined {
  const last = lines.find((line) => 'pid' in line);
  return last && browser && isSame(last, browser);
}

/**
 * The program begins. `seen`: every tab that is open now. In the same browser as before, as after an update, the tabs that
 * are missing were closed by the person. If the browser was started again, they may still come back.
 *
 * If it is not known which browser it was, a number that is still there means that it is the same. (Or the person closed
 * the last of them in the second without a program. Then its page can be opened again. That does no harm.)
 */
export function start(
  lines: readonly Saved[],
  seen: readonly SeenTab[],
  now: Time,
  browser?: BrowserRun,
): readonly [Tabs, readonly TabOrder[]] {
  const turn = begin(
    {
      open: new Map(),
      gone: new Map(),
      again: new Map(),
      early: new Map(),
      making: new Map(),
      jobs: new Set(),
      tries: 0,
    },
    now,
  );
  const there = new Map(seen.map((one) => [one.tab, one]));
  const same = sameBrowser(lines, browser) ?? lines.some((line) => 'tab' in line && there.has(line.tab));
  const ended = same ? {} : ({ before: true } as const);
  for (const line of lines) {
    if ('pid' in line) continue;
    else if ('gone' in line) turn.gone.set(line.gone, { ...goneOf(line), ...ended });
    else if (!('address' in line)) {
      const user = { is: 'nobody', since: now } as const;
      if (there.has(line.tab)) turn.open.set(line.tab, { ...blank, of: 'person', address: '', user, secret: true });
    } else {
      const { tab, idle, secret, since = now } = line;
      const current = same ? there.get(tab) : undefined;
      const address = restoredAddress(line, current?.address);
      const pageKey = current?.pageKey ?? line.pageKey;
      const user = { is: 'nobody', since: Math.min(since, now) } as const;
      if (current) turn.open.set(tab, { ...blank, of: 'agents', address, pageKey, user, idle, secret });
      else {
        const by = line.closing ?? (same ? 'person' : 'restart');
        const how: Gone['how'] =
          by === 'script' || by === 'person'
            ? { is: 'closed', by }
            : { is: 'lost', because: by, idle, next: { is: 'none' } };
        turn.gone.set(tab, { of: 'agents', address, pageKey, at: now, secret, how, ...ended });
      }
    }
  }
  for (const one of seen) appeared(turn, { on: 'appeared', ...one });
  const { orders: _, now: __, ...rest } = turn;
  const wake = wakeAt(turn);
  const orders: TabOrder[] = [{ do: 'save' }, ...(wake === undefined ? [] : [{ do: 'wake', at: wake } as const])];
  return [{ ...rest, wake, browser }, orders];
}

function goneOf(line: SavedGone): Gone {
  const { address, at: when, before } = line;
  const at = timed(when, before);
  if (line.by !== undefined) return { of: 'agents', address, ...at, secret: false, how: { is: 'closed', by: line.by } };
  const { because, idle, secret, now, made } = line;
  const next: Next = now === undefined ? { is: 'none' } : { is: 'opened', tab: now, by: made ? 'tabctl' : 'browser' };
  return { of: 'agents', address, pageKey: line.pageKey, ...at, secret, how: { is: 'lost', because, idle, next } };
}
