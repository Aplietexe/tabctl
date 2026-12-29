import { isUtf8 } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import type { Page } from 'playwright-core';
import { Shown, startOf, write } from '../../shared/answer.ts';
import type { Clean } from '../../shared/answer.ts';
import { sayAll } from '../../shared/facts.ts';
import type { Fact } from '../../shared/facts.ts';
import type { Unsaid } from '../../shared/facts/job.ts';
import { withoutLogin } from '../../shared/login-in-address.ts';
import type { JobId, TabId } from '../../shared/names.ts';
import type { Secrets } from '../../shared/secrets.ts';
import type { Browser } from '../browser.ts';
import type { Final, Note } from '../kept.ts';
import { inFolder } from '../folder.ts';
import { learnAll } from '../passwords.ts';
import { kindOf } from '../relay/inside.ts';
import { failedAt, lineOf, messageOf, withoutText } from '../scripts/code.ts';
import { within } from '../within.ts';
import { Told } from '../scripts/script.ts';
import type { Aside, End, Script } from '../scripts/script.ts';
import type { Doings } from './doings.ts';
import type { Names } from './refusals.ts';
import { piecesOf } from './value.ts';
import type { Piece } from './value.ts';

export interface Around {
  readonly browser: Browser;
  readonly secrets: Secrets;
  readonly names: (script: Script) => Names;
  readonly tabsOf: (job: JobId) => readonly TabId[];
  readonly give: (script: Script, file: string) => Promise<string>;
  readonly windowsOver: (script: Script) => Promise<void>;
  readonly filesOver: (script: Script) => Promise<void>;
  readonly doings: Doings;
}

export class Report {
  readonly #around: Around;
  constructor(around: Around) {
    this.#around = around;
  }

  #clean(script: Script): Clean {
    return (text) => this.#around.secrets.clean(text, script.tabs);
  }

  async make(script: Script, end: End): Promise<Final> {
    const { browser, doings, filesOver, names, tabsOf, windowsOver } = this.#around;
    const isOver = end.how === 'finished' || end.how === 'failed';
    await script.allFinished();
    // What the page itself has put into a password field was typed by nobody.
    const silent = await learnAll(this.#around, tabsOf(script.job), isOver ? PASSWORDS : READING);
    const value = end.how === 'finished' ? this.notesOf(script, [end.gave]) : [];
    const unused = script.blank && browser.tabOf(script.blank);
    const remaining = () => tabsOf(script.job).filter((tab) => tab !== unused);
    const early = remaining().map(async (tab) => {
      if (browser.does(tab) !== 'acts') return;
      const possible = await within(READING, browser.call('earlyPermissions', { tab }));
      for (const permission of possible ?? [])
        script.tell({ about: 'window', tab: names(script).tab(tab), is: 'possible permission', permission });
    });
    const pages = remaining().flatMap((tab) => browser.pageOf(tab) ?? []);
    // A page that prints stands still, and could not be read. Whoever stopped the script does not wait for a long PDF.
    const printed = (): Promise<unknown> => (isOver ? windowsOver(script) : within(READING, windowsOver(script)));
    await printed();
    const inPages = isOver ? await doings.facts(script, pages, end.how === 'failed') : [];
    // Its last click may have printed only now, or saved a file.
    await printed();
    await filesOver(script);
    await Promise.all(early);
    await script.allFinished();
    const { unfinished, pageCode } = leftUnderWay(script, end.how);
    const told = script.facts;
    const open = remaining();
    // Chrome also cuts the connection when a tab closes. A known app redirect has its own advice.
    const gaps: Fact[] = [];
    for (const id of open) {
      if (!script.disconnected.has(id)) continue;
      const tab = names(script).tab(id);
      if (
        !told.some(
          (f) => f.about === 'window' && f.is === 'app' && f.possiblePrompt && f.tab.written() === tab.written(),
        )
      )
        gaps.push({ about: 'window', tab, is: 'missed prompt' });
    }
    const facts = this.#withoutSecret(script, [
      ...howItEnded(script, end, names(script), pageCode),
      ...unfinished,
      ...told,
      ...gaps,
      ...script.asides.filter(({ error }) => end.how !== 'failed' || error !== end.error).map(asideOf(script)),
      ...inPages,
      ...silent.map((tab): Fact => ({ about: 'tab', is: 'passwords unknown', tab: names(script).tab(tab) })),
    ]);
    if (end.how === 'finished' && end.gave === undefined && !facts.length)
      facts.push({ about: 'job', is: 'returned nothing' });
    facts.push(await this.#left(script, open));
    const lines: readonly Note[] = write(sayAll(facts), this.#clean(script));
    const kept = hasSecret(script) ? lines.map(unsaved) : lines;
    return { ok: end.how === 'finished', notes: [...value, ...kept], tabs: open, ...(pageCode && { pageCode }) };
  }

  /** Whatever is about a page marked secret goes, and one sentence says so. */
  #withoutSecret(script: Script, facts: readonly Fact[]): Fact[] {
    const names = this.#around.names(script);
    const secret = new Map([...script.secretTabs].map((tab) => [names.tab(tab).written(), names.tab(tab)]));
    const isAbout = (fact: Fact): boolean =>
      (fact.about === 'page' || fact.about === 'window' || fact.about === 'file') &&
      'tab' in fact &&
      secret.has(fact.tab.written());
    return [
      ...facts.filter((fact) => !isAbout(fact)),
      ...secret.values().map((tab): Fact => ({ about: 'tab', is: 'secret', tab })),
    ];
  }

  notesOf(script: Script, values: readonly unknown[]): readonly Note[] {
    const isSecret = hasSecret(script);
    const images: Note[] = [];
    const texts: string[] = [];
    for (const piece of values.flatMap((value) => piecesOf(value, (inside) => this.#nameOf(script, inside))))
      if ('text' in piece) texts.push(piece.text);
      else if ('image' in piece) images.push(piece);
      else if (isSecret) texts.push(`(${piece.bytes.length} bytes)`);
      else this.#save(script, piece);
    const said = texts.join(' ');
    this.#around.doings.handedOn(script, said);
    const notes = [...(texts.length ? write([new Shown(said)], this.#clean(script)) : []), ...images];
    return isSecret ? notes.flatMap(inMemory) : notes;
  }

  #nameOf(script: Script, value: object): string | undefined {
    const { browser, names } = this.#around;
    const tab = kindOf(value) === 'Page' ? browser.tabOf(value as Page) : undefined;
    if (tab === undefined) return undefined;
    if (script.blank && browser.tabOf(script.blank) === tab) script.blank = undefined;
    return names(script).tab(tab).written();
  }

  #save(script: Script, { name, bytes: given }: Extract<Piece, { bytes: unknown }>): void {
    const { browser, give } = this.#around;
    const bytes = this.#cleaned(script, given);
    if (bytes !== given) script.tell({ about: 'job', is: 'bytes cleaned', name });
    const saving = inFolder(browser.downloads, name, (file) => writeFile(file, bytes, { mode: 0o600 }))
      .then((file) => give(script, file))
      .catch((error: unknown) => script.failedAside(error, error));
    script.unfinished.add(saving);
  }

  #cleaned(script: Script, bytes: Uint8Array): Uint8Array {
    if (!isUtf8(bytes)) return bytes;
    const text = Buffer.from(bytes).toString();
    const clean = this.#clean(script)(text);
    return clean === text ? bytes : Buffer.from(clean);
  }

  async #left(script: Script, open: readonly TabId[]): Promise<Fact> {
    const all = open.length ? await this.#around.browser.call('tabs', {}).catch(() => []) : [];
    const names = this.#around.names(script);
    const tabs = open.map((id) => {
      const title = script.secretTabs.has(id) ? undefined : (all.find((one) => one.id === id)?.title ?? '');
      return { tab: names.tab(id), title };
    });
    return { about: 'tab', is: 'left open', tabs };
  }
}

/** As long as a script has a page marked secret, nothing that it says is saved, and no error in its own words is given. */
const hasSecret = (script: Script): boolean => script.secretTabs.size > 0;

const MOST = 12_000;

function inMemory(note: Note): readonly Note[] {
  if (!('text' in note) || note.text.length <= MOST) return [unsaved(note)];
  const text = startOf(note.text, MOST);
  const cut = sayAll([{ about: 'job', is: 'secret cut', shown: text.length, has: note.text.length }]);
  return [unsaved({ text }), ...write(cut, (words) => words)];
}
const unsaved = (note: Note): Note => ({ ...note, onlyInMemory: true });

const READING = 1_000;
/** But for its passwords: without them a word in the answer could be one. */
const PASSWORDS = 5_000;

function howItEnded(script: Script, end: End, names: Names, pageCode: readonly TabId[] | undefined): readonly Fact[] {
  switch (end.how) {
    case 'finished':
      return [];
    case 'failed': {
      const { error } = end;
      const at = failedAt(script.order, error);
      if (!(error instanceof Told)) return [{ about: 'job', is: 'failed', error: said(script, error), at }];
      return script.ran ? [{ about: 'job', is: 'failed', error: undefined, at }, ...error.facts] : error.facts;
    }
    case 'frozen':
      return [{ about: 'job', is: 'frozen', at: end.at, forMs: end.forMs }];
    case 'stopped': {
      const afterMs = Date.now() - script.began;
      const job = names.job(script.job);
      const tabs = pageCode?.map((tab) => names.tab(tab));
      return [{ about: 'job', is: 'stopped', job, afterMs, by: end.by, pageCode: tabs }];
    }
  }
}

function leftUnderWay(script: Script, how: End['how']) {
  const unfinished: Fact[] = [];
  const running = new Set<TabId | undefined>();
  for (const one of script.leftUnderWay) {
    const became = one.became();
    if (became === 'in the page') running.add(one.tab);
    if (how !== 'finished' && how !== 'failed') continue;
    const at = lineOf(script.order, one.asked);
    unfinished.push({ about: 'job', is: 'left under way', how, call: one.call, at, became });
  }
  const pageCode = running.size ? [...running].filter((tab) => tab !== undefined) : undefined;
  return { unfinished, pageCode };
}

const said = (script: Script, error: unknown): string | Unsaid =>
  hasSecret(script) && !(error instanceof Told) ? withoutText(error) : withoutLogin(messageOf(error));

const asideOf =
  (script: Script) =>
  ({ error, event }: Aside): Fact => {
    const at = failedAt(script.order, error);
    return { about: 'job', is: 'aside failed', event, error: said(script, error), at };
  };
