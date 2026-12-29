// What a job has to show, as it is kept until somebody collects it. Passwords and secrets are out of it already.
import type { TabId } from '../shared/names.ts';
import { write } from '../shared/answer.ts';
import { sayAll } from '../shared/facts.ts';
import { checked } from '../shared/reach.ts';
import { flag, list, number, object, record, text } from '../shared/wire-in.ts';
import type { Check } from '../shared/wire-in.ts';
import type { Part } from '../shared/wire.ts';

export interface Image {
  readonly mime: string;
  readonly base64: string;
}
export type Note = (Part | { readonly file: string } | { readonly image: Image }) & {
  /** Of a script that had a page marked secret, so it must not get on disk. */
  readonly onlyInMemory?: true;
};

export interface Final {
  readonly ok: boolean;
  readonly notes: readonly Note[];
  readonly tabs: readonly TabId[];
  /** Code may continue in these tabs. An empty list means the tab was unknown. */
  readonly pageCode?: readonly TabId[];
}

const [NOT_KEPT] = write(sayAll([{ about: 'job', is: 'secret not kept' }]), (text) => text);
/** What is saved of a note. Agents count notes, so there is one in the place of each. */
export const isNotKept = (note: Note): boolean =>
  'line' in note && NOT_KEPT !== undefined && 'line' in NOT_KEPT && note.line === NOT_KEPT.line;
export const forDisk = (note: Note): Note => (note.onlyInMemory && NOT_KEPT ? NOT_KEPT : note);

const note: Check<Note> = (value) => {
  const given = record(value);
  if ('image' in given) return object({ image: object({ mime: text, base64: text }) })(value);
  if ('file' in given) return object({ file: text })(value);
  return 'line' in given ? object({ line: text })(value) : object({ text })(value);
};
const tabs = list((value) => number(value) as TabId);
const final: Check<Final> = object({ ok: flag, notes: list(note), tabs }, { pageCode: tabs });

export const parsers = {
  note: (value: unknown): Note | undefined => checked(note, value),
  answer: (value: unknown): Final | undefined => checked(final, value),
};
