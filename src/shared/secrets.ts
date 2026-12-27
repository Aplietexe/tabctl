// The passwords that were typed and what agents marked as secret. Only in memory, never on disk.
// They are taken out of everything that is said, before anything is cut: half a password would no longer be found.
import type { TabId } from './names.ts';
import { spelling, visible } from './spelling.ts';

/** From this length on, a password is not an ordinary word or number, so it is taken out everywhere. */
const UNMISTAKABLE = 8;
/** Up to this length it is only taken out where it stands alone. */
const TINY = 3;

interface Secret {
  readonly text: string;
  /** Where it was typed. What an agent marked stays out of everything. */
  readonly tabs: Set<TabId> | 'all';
  readonly find: RegExp;
}

/** What stands in its place. */
export const hidden = (length: number): string => `(hidden, ${length} character${length === 1 ? '' : 's'})`;
/** Also as it looks in an address. */
const HIDDEN = /(\(hidden,[ -]\d+[ -]characters?\))/;

export class Secrets {
  readonly #known = new Map<string, Secret>();
  /** The latest in each tab, by who told it: passwords are typed in several at once, and one can be told twice. */
  readonly #latest = new Map<string, { readonly text: string; readonly isNew: boolean }>();
  readonly #changed: () => void;

  /** `changed`: there is one more or one less. */
  constructor(changed: () => void = () => {}) {
    this.#changed = changed;
  }

  /** What a password field in this tab holds now. Called at each key. `by`: each tells it in order, for itself. */
  typed(text: string, tab: TabId, by: 'page' | 'browser' | 'reading' = 'browser'): void {
    if (visible(text) === '') return;
    const last = this.#latest.get(`${by} ${tab}`);
    const isNew = this.#add(text, tab);
    this.#latest.set(`${by} ${tab}`, { text, isNew });
    // Someone types it key by key. Without this, the first letter of a password would be taken out of every sentence.
    const goesOn = last && text.length === last.text.length + 1 && text.startsWith(last.text);
    if (last && goesOn && last.isNew && visible(last.text).length < UNMISTAKABLE) this.#remove(last.text, tab);
  }

  /** An agent said that this must stay out of every answer. */
  mark(text: string): void {
    if (visible(text) === '') return;
    this.#known.set(text, { text, tabs: 'all', find: spelling(text) });
    this.#changed();
  }

  /** `tabs`: the ones that this text says something about. All of them for what gets on disk, which outlives its tab. */
  clean(text: string, tabs: Iterable<TabId> | 'all'): string {
    const about = new Set(tabs === 'all' ? [] : tabs);
    const hide = [...this.#known.values()].filter(
      (secret) =>
        tabs === 'all' ||
        secret.tabs === 'all' ||
        visible(secret.text).length >= UNMISTAKABLE ||
        !secret.tabs.isDisjointFrom(about),
    );
    // What was cleaned before stays as it is.
    return text
      .split(HIDDEN)
      .map((piece, i) => (i % 2 ? piece : cover(piece, hide)))
      .join('');
  }

  /** Is one of them in this? Then it must not be saved. Asks for those of all tabs: a file outlives its tab. */
  holds(text: string): boolean {
    return [...this.#known.values()].some((secret) => placesOf(text, secret).length > 0);
  }

  /** Does one of them belong to this tab? What an agent marked can be shown by any. */
  isAbout(tab: TabId): boolean {
    return [...this.#known.values()].some(({ tabs }) => tabs === 'all' || tabs.has(tab));
  }

  /** As much of an address as may be saved. It still leads to the same site, and mostly to the same page. */
  addressForDisk(address: string): string {
    if (!this.holds(address) || !URL.canParse(address)) return address;
    const { origin, pathname } = new URL(address);
    return [origin + pathname, `${origin}/`].find((shorter) => !this.holds(shorter)) ?? 'about:blank';
  }

  /** For the program that takes over in an update. It goes through memory only. */
  export(): string {
    return JSON.stringify(
      [...this.#known.values()].map(({ text, tabs }) => ({ text, tabs: tabs === 'all' ? 'all' : [...tabs] })),
    );
  }

  import(exported: string): void {
    const list: unknown = JSON.parse(exported);
    if (!Array.isArray(list) || !list.every(isExported)) throw new Error('These are not the secrets of a program.');
    for (const { text, tabs } of list) {
      if (tabs === 'all') this.mark(text);
      else for (const tab of tabs) this.#add(text, tab);
    }
  }

  #add(text: string, tab: TabId): boolean {
    const known = this.#known.get(text);
    if (known?.tabs === 'all' || known?.tabs.has(tab)) return false;
    if (known) known.tabs.add(tab);
    else this.#known.set(text, { text, tabs: new Set([tab]), find: spelling(text, visible(text).length <= TINY) });
    this.#changed();
    return true;
  }

  #remove(text: string, tab: TabId): void {
    const known = this.#known.get(text);
    if (!known || known.tabs === 'all') return;
    known.tabs.delete(tab);
    if (known.tabs.size === 0) this.#known.delete(text);
    this.#changed();
  }
}

function isExported(entry: unknown): entry is { text: string; tabs: 'all' | TabId[] } {
  if (typeof entry !== 'object' || entry === null || !('text' in entry) || !('tabs' in entry)) return false;
  const { text, tabs } = entry;
  return typeof text === 'string' && (tabs === 'all' || (Array.isArray(tabs) && tabs.every(Number.isInteger)));
}

interface Place {
  readonly from: number;
  readonly to: number;
  readonly length: number;
}

/** They can overlap, so first all places are found and then each stretch is replaced as one. */
function cover(text: string, secrets: readonly Secret[]): string {
  const places = secrets.flatMap((secret) => placesOf(text, secret)).toSorted((a, b) => a.from - b.from || b.to - a.to);
  const stretches: Place[] = [];
  for (const place of places) {
    const last = stretches.at(-1);
    if (!last || place.from >= last.to) stretches.push(place);
    else if (place.to > last.to)
      stretches[stretches.length - 1] = { from: last.from, to: place.to, length: place.to - last.from };
  }
  let clean = '';
  let at = 0;
  for (const { from, to, length } of stretches) {
    clean += text.slice(at, from) + hidden(length);
    at = to;
  }
  return clean + text.slice(at);
}

function placesOf(text: string, secret: Secret): Place[] {
  const places: Place[] = [];
  const { find } = secret;
  find.lastIndex = 0;
  for (let match = find.exec(text); match; match = find.exec(text)) {
    places.push({ from: match.index, to: match.index + match[0].length, length: secret.text.length });
    // The next one may start inside this one. Not between the two halves of a character: the search would step back.
    find.lastIndex = match.index + ((text.codePointAt(match.index) ?? 0) > 0xffff ? 2 : 1);
  }
  return places;
}
