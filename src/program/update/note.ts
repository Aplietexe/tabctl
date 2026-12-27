// The note on disk about what this program knows by heart: what each tab has, by name only. The next program tells the first
// script that uses the tab what of it is gone. It is how a loss is noticed: when the program dies without a word, and when
// it ends for an update and its memory never arrives.
import { rm } from 'node:fs/promises';
import { inHome, readJson, replaceFile } from '../../shared/home.ts';
import type { ProfileId, TabId } from '../../shared/names.ts';
import { checked } from '../../shared/reach.ts';
import { flag, list, number, object, text } from '../../shared/wire-in.ts';

export interface Had {
  readonly tab: TabId;
  readonly kept: readonly string[];
  readonly lost: readonly string[];
  readonly listened: boolean;
  readonly guarded: boolean;
  /** What was to go along never arrived. */
  readonly gone: boolean;
  readonly crashed: boolean;
}
export interface Note {
  /** The program that wrote this has ended or is about to, and its memory is on its way. Otherwise it still runs, or died. */
  readonly coming: boolean;
  readonly tabs: readonly Had[];
  readonly references?: number;
}

const had = object<Had>({
  tab: (value) => number(value) as TabId,
  kept: list(text),
  lost: list(text),
  listened: flag,
  guarded: flag,
  gone: flag,
  crashed: flag,
});
const note = object<Omit<Note, 'references'>, { readonly references: number }>(
  { coming: flag, tabs: list(had) },
  { references: number },
);

export class NoteOnDisk {
  readonly #file: string;
  #last: Promise<void> = Promise.resolve();
  #text: string | undefined;

  constructor(profile: ProfileId) {
    this.#file = inHome('tabs', `${profile}.update`);
  }

  async read(): Promise<Note> {
    return checked(note, await readJson(this.#file)) ?? { coming: false, tabs: [] };
  }

  /** One after the other, so that the newest is the one that stays. */
  write(now: Note): Promise<void> {
    const text = now.coming || now.tabs.length || now.references ? JSON.stringify(now) : '';
    if (text === this.#text) return this.#last;
    this.#text = text;
    const work = () => (text ? replaceFile(this.#file, text) : rm(this.#file, { force: true }));
    const done = this.#last.then(work);
    this.#last = done.catch(() => {});
    return done;
  }
}
