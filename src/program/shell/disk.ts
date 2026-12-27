// What outlives the program: its jobs, each in a file of its own, the agents' tabs, which tabs went past a warning, and
// what tabs marked secret have shown.
import { rm } from 'node:fs/promises';
import path from 'node:path';
import type { JobFile } from '../../core/jobs-saved.ts';
import { inHome, readJson, readText, replaceFile } from '../../shared/home.ts';
import type { JobId, ProfileId, TabId } from '../../shared/names.ts';
import { checked, namesIn } from '../../shared/reach.ts';
import { list, number, text } from '../../shared/wire-in.ts';

const isJob = (name: string): name is JobId => /^[a-z0-9]{1,40}$/.test(name);

export class Disk {
  readonly #jobs: string;
  readonly #tabs: Latest;
  readonly #past: string;
  readonly #secret: Latest;
  /** The second thread writes this file before it ends a program that a system command holds. */
  readonly blocked: string;

  constructor(profile: ProfileId, failed: (what: string) => void) {
    this.#jobs = inHome('jobs', profile);
    this.#tabs = new Latest(inHome('tabs', `${profile}.json`), 'the tabs', failed);
    this.#past = inHome('tabs', `${profile}.past.json`);
    this.#secret = new Latest(inHome('tabs', `${profile}.secret.json`), 'what was secret', failed);
    this.blocked = inHome('run', `${profile}.blocked`);
  }

  async wasBlocked(): Promise<boolean> {
    const was = (await readText(this.blocked)) !== undefined;
    if (was) await rm(this.blocked, { force: true });
    return was;
  }

  tabs(): Promise<string | undefined> {
    return readText(this.#tabs.file);
  }
  saveTabs(text: string): void {
    this.#tabs.save(text);
  }

  async secretPages(): Promise<readonly string[]> {
    return checked(list(text), await readJson(this.#secret.file)) ?? [];
  }
  saveSecretPages(known: readonly string[]): void {
    this.#secret.save(JSON.stringify(known));
  }

  async pastWarnings(): Promise<readonly number[]> {
    return checked(list(number), await readJson(this.#past)) ?? [];
  }
  savePastWarnings(tabs: readonly TabId[]): Promise<void> {
    return replaceFile(this.#past, JSON.stringify(tabs));
  }

  async jobs(): Promise<readonly JobFile[]> {
    const names = (await namesIn(this.#jobs)).map((name) => path.basename(name, '.json')).filter(isJob);
    return Promise.all(names.map(async (job) => ({ job, text: await readText(this.#file(job)).catch(() => '') })));
  }

  saveJob(job: JobId, text: string): Promise<void> {
    return replaceFile(this.#file(job), text);
  }
  async forgetJob(job: JobId): Promise<void> {
    await rm(this.#file(job), { force: true });
  }

  async done(): Promise<void> {
    await Promise.all([this.#tabs.writing, this.#secret.writing]);
  }

  #file = (job: JobId): string => path.join(this.#jobs, `${job}.json`);
}

/** A file that is written often, one after the other. Only the newest counts. */
class Latest {
  readonly file: string;
  readonly #what: string;
  readonly #failed: (what: string) => void;
  #next: string | undefined;
  writing: Promise<void> | undefined;

  constructor(file: string, what: string, failed: (what: string) => void) {
    this.file = file;
    this.#what = what;
    this.#failed = failed;
  }

  save(content: string): void {
    this.#next = content;
    this.writing ??= this.#write().finally(() => (this.writing = undefined));
  }

  async #write(): Promise<void> {
    while (this.#next !== undefined) {
      const content = this.#next;
      this.#next = undefined;
      await replaceFile(this.file, content).catch((error: unknown) =>
        this.#failed(`${this.#what} could not be saved: ${String(error)}`),
      );
    }
  }
}
