// What a program hands over to the one that follows it in an update, and what it got from the one before. Both ends are here,
// because each program is first the one and then the other. If it dies instead, the next one can say what was lost with it.
import type { ProfileId, TabId } from '../../shared/names.ts';
import type { Secrets } from '../../shared/secrets.ts';
import type { TabFact } from '../../shared/facts/tab.ts';
import type { Numbers } from '../relay/numbers.ts';
import type { Shelf } from '../scripts/shelf.ts';
import { keep } from './keeper.ts';
import { pack, unpack } from './memory.ts';
import type { Packed } from './memory.ts';
import { NoteOnDisk } from './note.ts';
import type { Had, Note } from './note.ts';

export interface Around {
  readonly profile: ProfileId;
  readonly secrets: Secrets;
  readonly shelf: Shelf;
  readonly listens: (tab: TabId) => boolean;
  readonly isOpen: (tab: TabId) => boolean;
  readonly isSame: boolean | undefined;
  readonly numbers: Numbers;
  readonly guard: (tab: TabId) => void;
  readonly failed: (error: unknown) => void;
}

/** The keeper hands it over within moments of the new program's start. After this, it is gone. */
const COMES_WITHIN = 10_000;

type Since = Pick<Extract<TabFact, { is: 'started again since' }>, 'why' | 'listened' | 'forgot' | 'store'>;

export class Handover {
  readonly #around: Around;
  readonly #note: NoteOnDisk;
  readonly #since = new Map<TabId, Had>();
  readonly #arrived = Promise.withResolvers<boolean>();
  #waiting = false;
  /** The note says that this program is about to end, and has to stay like that. */
  #promised = false;
  /** No script may run before: it could show a password that this program does not know yet. */
  readonly ready: Promise<void>;

  constructor(around: Around, note: NoteOnDisk, { coming, tabs, references = 0 }: Note) {
    this.#around = around;
    this.#note = note;
    around.numbers.goOnFrom(references);
    around.numbers.onReserved = () => void this.remember();
    for (const had of tabs) {
      if (!around.isOpen(had.tab)) continue;
      this.#since.set(had.tab, had);
      if (!coming) this.#isGone(had, true);
    }
    // Nobody has the memory of a browser that has ended. If that is not known, none of its tabs is there any more.
    const comes = coming && (around.isSame ?? (this.#since.size > 0 || tabs.length === 0));
    this.ready = comes ? this.#waits() : Promise.resolve();
  }

  // --- the one that follows

  /** False when it could not be read, so that nobody thinks it has arrived. */
  takes(memory: string): boolean {
    // It is of a browser that has ended, or came too late: what was lost has been told by now.
    if (!this.#waiting) return true;
    const { secrets, shelf, isOpen } = this.#around;
    const given = unpack(memory);
    if (!given) return false;
    secrets.import(given.secrets);
    for (const { tabs, store } of given.stores) shelf.put(tabs.filter(isOpen), store);
    this.#arrived.resolve(true);
    return true;
  }

  async #waits(): Promise<void> {
    this.#waiting = true;
    const timer = setTimeout(() => this.#arrived.resolve(false), COMES_WITHIN);
    const arrived = await this.#arrived.promise;
    clearTimeout(timer);
    this.#waiting = false;
    if (!arrived) for (const had of this.#since.values()) this.#isGone(had, false);
    await this.remember();
  }
  /** Nobody knows any more what must not be shown of this tab. */
  #isGone(had: Had, crashed: boolean): void {
    this.#since.set(had.tab, { ...had, gone: true, crashed: had.crashed || crashed });
    if (had.guarded) this.#around.guard(had.tab);
  }
  closed(tab: TabId): void {
    this.#since.delete(tab);
    void this.remember();
  }

  /** What a script should know of a tab that it uses, if the program was replaced since the last use. Told once. */
  since(tab: TabId): Since | undefined {
    const had = this.#since.get(tab);
    if (!had) return undefined;
    this.#since.delete(tab);
    void this.remember();
    const { gone, kept, lost, listened, guarded, crashed } = had;
    const why = crashed ? 'crash' : 'update';
    const names = [...kept, ...lost];
    const forgot = gone && guarded;
    if (gone && names.length) return { why, listened, forgot, store: { lost: names } };
    if (!listened && !lost.length && !forgot) return undefined;
    return { why, listened, forgot, store: gone ? 'empty' : lost.length ? { except: lost } : 'kept' };
  }

  async remember(): Promise<void> {
    if (this.#promised) return;
    const all = this.#around.shelf.all().map(({ tabs, store }) => ({ tabs, kept: Object.keys(store), lost: [] }));
    await this.#write(false, this.#had(all)).catch(this.#around.failed);
  }
  async browserEnded(): Promise<void> {
    await this.#note.write({ coming: false, tabs: [] });
  }

  // --- the one that ends

  /** Before the promise to end is given. If this program dies from here on, the next one can say what was lost with it. */
  async promises(): Promise<void> {
    this.#promised = true;
    await this.#write(true, this.#pack().tabs);
  }
  async staysAfterAll(): Promise<void> {
    this.#promised = false;
    await this.remember();
  }
  async leaves(key: string): Promise<void> {
    const { text, tabs } = this.#pack();
    // Scripts may have recorded something since.
    await this.#write(true, tabs).catch(this.#around.failed);
    await keep({ profile: this.#around.profile, key, memory: text });
  }

  #write(coming: boolean, tabs: readonly Had[]): Promise<void> {
    return this.#note.write({ coming, tabs, references: this.#around.numbers.reserved });
  }
  #pack(): { readonly text: string; readonly tabs: readonly Had[] } {
    const { secrets, shelf } = this.#around;
    const { text, all } = pack(secrets, shelf.all());
    return { text, tabs: this.#had(all) };
  }

  #had(all: readonly Packed[]): readonly Had[] {
    const { secrets, listens } = this.#around;
    // Those that nobody has used since the program before this one still have something to be told.
    const tabs = new Map(this.#since);
    for (const { tabs: its, kept, lost } of all)
      for (const tab of its) {
        const before = tabs.get(tab);
        const clean = (names: readonly string[]) => names.map((name) => secrets.clean(name, 'all'));
        const had = {
          tab,
          kept: clean(kept),
          lost: [...new Set([...(before?.lost ?? []), ...clean(lost)])],
          listened: before?.listened === true || listens(tab),
          guarded: secrets.isAbout(tab),
          gone: false,
          crashed: false,
        };
        if (had.kept.length || had.lost.length || had.listened || had.guarded) tabs.set(tab, had);
      }
    return [...tabs.values()];
  }
}
