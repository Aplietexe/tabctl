// The tabs as scripts have them: which script a tab belongs to, what a script gets when it asks for one, and what it hears
// when it may not have it. What is decided about them is the core's (shell/tabs.ts).
import type { Page } from 'playwright-core';
import type { Saved, SeenTab } from '../core/tabs-saved.ts';
import { start, write } from '../core/tabs-saved.ts';
import { CONNECT, SILENT } from '../core/tabs-time.ts';
import { useOf } from '../core/tabs.ts';
import type { BrowserRun } from '../core/tabs.ts';
import { Name } from '../shared/answer.ts';
import type { JobId, TabId } from '../shared/names.ts';
import type { Secrets } from '../shared/secrets.ts';
import type { Browser } from './browser.ts';
import { settled } from './pages.ts';
import type { Requests } from './pages.ts';
import { sayer } from './of-tab.ts';
import { pageAround } from './relay/inside.ts';
import { ARRIVES } from './report/new-tabs.ts';
import { factOfWindow, factsOf, questionFact } from './report/refusals.ts';
import type { Names, Now } from './report/refusals.ts';
import { ENDED } from './scripts/ended.ts';
import { Listeners } from './scripts/listeners.ts';
import { Told } from './scripts/script.ts';
import type { Script } from './scripts/script.ts';
import type { Shelf } from './scripts/shelf.ts';
import { whose } from './scripts/whose.ts';
import type { Windows } from './seams.ts';
import type { Disk } from './shell/disk.ts';
import type { Queue } from './shell/queue.ts';
import type { Handover } from './update/handover.ts';
import { Refused, TabShell } from './shell/tabs.ts';
import { within } from './within.ts';

export interface Around {
  readonly browser: Browser;
  readonly queue: Queue;
  readonly disk: Disk;
  readonly windows: Windows;
  readonly secrets: Secrets;
  readonly requests: Requests;
  readonly shelf: Shelf;
  readonly handover: Pick<Handover, 'since'>;
  scriptOf(job: JobId): Script | undefined;
  got(script: Script, tab: TabId): void;
  failed(error: unknown): void;
}

export const namesFor = ({ order: { at } }: Script): Names => ({
  tab: (tab) => Name.tab(at, tab),
  job: (job) => Name.job(at, job),
});

export class ScriptTabs {
  readonly shell: TabShell;
  readonly listeners: Listeners;
  readonly #around: Around;
  readonly #numbers = new WeakMap<Page, TabId>();
  readonly #answeredWith = new Map<TabId, string>();

  constructor(around: Around, saved: readonly Saved[], open: readonly SeenTab[], run: BrowserRun | undefined) {
    this.#around = around;
    const { browser, queue, disk, windows, secrets, requests, shelf } = around;
    this.listeners = new Listeners({
      tabOf: (value) => {
        const page = pageAround(value);
        return page && browser.tabOf(page);
      },
      isOf: (script, tab) => this.isOf(script, tab),
      hearConsole: (tab, on) => browser.hearConsole(tab, on),
      listened: (tab, on) => this.shell.send({ on: 'listened', tab, listened: on }),
    });
    this.shell = new TabShell(
      {
        browser,
        queue,
        windows,
        settled: (page) => settled(browser, page, requests),
        save: (state) => disk.saveTabs(write(state, (address) => secrets.addressForDisk(address))),
        tell: (job, fact) => {
          const script = around.scriptOf(job);
          if (!script) return;
          if (fact.is === 'stood still') {
            if (fact.became.is === 'opened again') this.#got(job, fact.became.now);
            return script.tell(factOfWindow(fact, namesFor(script)));
          }
          const typed = this.#answeredWith.get(fact.tab) ?? '';
          script.tellLater(() => questionFact(fact, namesFor(script), typed, !this.shell.state.open.has(fact.tab)));
        },
        answers: (tab) => this.listeners.has(tab, 'dialog', (script) => !script.over),
        hears: (tab) => this.listeners.has(tab, 'dialog'),
        got: (job, tab) => this.#got(job, tab),
        opening: (job, work, again) => {
          const script = around.scriptOf(job);
          if (!script) return;
          if (again === undefined) return void script.unfinished.add(within(SILENT + ARRIVES, work, script.stopped));
          let pending = true;
          const done = work.finally(() => (pending = false));
          script.unfinished.add(within(CONNECT + ARRIVES, done, script.stopped));
          script.tellLater(() =>
            pending ? { about: 'tab', is: 'window stood still', address: again, became: 'opening' } : undefined,
          );
        },
      },
      start(saved, open, Date.now(), run),
    );
    browser.onEvent((event) => {
      if (event.on !== 'removed') return;
      shelf.closed(event.tab);
      queue.add(() => this.listeners.closed(event.tab));
    });
    // The program's own calls wait for nothing: they are part of what is waited for.
    browser.beforeEach((tab) => {
      if (!whose()) return undefined;
      const [heard, connected] = [this.listeners.ready(tab), this.shell.ready(tab)];
      return heard || connected ? Promise.all([heard, connected]) : undefined;
    });
  }

  #got(job: JobId, tab: TabId): void {
    const { browser, shelf, handover } = this.#around;
    const script = this.#around.scriptOf(job);
    if (!script) return;
    script.tabs.add(tab);
    if (this.isSecret(tab)) script.secretTabs.add(tab);
    if (!this.shell.state.open.has(tab)) return;
    shelf.joined(script, tab);
    const since = handover.since(tab);
    if (since) script.tell({ about: 'tab', is: 'started again since', tab: namesFor(script).tab(tab), ...since });
    this.#around.got(script, tab);
    const page = browser.pageOf(tab);
    if (page) {
      this.#numbers.set(page, tab);
      void script.setups.join(page).catch((error: unknown) => this.#around.failed(error));
    }
    this.listeners.joined(tab);
  }

  numberOf = (page: Page): TabId | undefined => this.#numbers.get(page) ?? this.#around.browser.tabOf(page);
  isSecret = (tab: TabId): boolean => {
    const { open, gone } = this.shell.state;
    return (open.get(tab) ?? gone.get(tab))?.secret === true;
  };

  userOf(tab: TabId): Script | undefined {
    const { open, gone } = this.shell.state;
    const user = open.get(tab)?.user;
    const job = user?.is === 'job' ? user.job : gone.get(tab)?.job;
    return job && this.#around.scriptOf(job);
  }

  isOf = (script: Script, tab: TabId): boolean => script.tabs.has(tab) || this.shell.isFor(script.job, tab);

  usedBy(script: Script, tab: TabId): string | undefined {
    const job = useOf(this.shell.state, tab)?.by;
    return job && `${script.order.at}/job-${job}`;
  }

  use = (script: Script, tab: TabId): Promise<Page> => this.#orTold(script, this.shell.use(script.job, tab));
  make = (script: Script): Promise<Page> => this.#orTold(script, this.shell.make(script.job));

  answer = async (tab: TabId, yes: boolean, text?: string): Promise<void> => {
    this.#answeredWith.set(tab, text ?? '');
    return this.shell.answer(tab, yes, text);
  };

  /** What the core refuses reaches the script as an error, and its answer as facts. */
  async #orTold(script: Script, made: Promise<Page>): Promise<Page> {
    try {
      const page = await made;
      await script.setups.join(page);
      return page;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      const { why } = error;
      const ran = script.ran ? 'until here' : 'not at all';
      const facts = await factsOf(why, ran, namesFor(script), this.#now);
      if (why.is === 'reopened') this.#around.got(script, why.now);
      throw facts.length ? new Told(facts) : new Error(ENDED);
    }
  }

  readonly #now: Now = async (tab) => {
    const all = await this.#around.browser.call('tabs', {}).catch(() => []);
    const found = all.find(({ id }) => id === tab);
    const say = sayer({ secrets: this.#around.secrets, isSecret: this.isSecret }, tab);
    return found && say && { address: say(found.url), title: say(found.title), complete: found.complete };
  };
}
