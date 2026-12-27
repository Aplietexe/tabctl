// Stands for the browser and the rest of the program, as far as files need them: a list of downloads that the test
// changes, in the order in which real browsers tell of it (test/system/files holds that against them).
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { Download, Response } from 'playwright-core';
import type { Browser, TabEvent } from '../../../src/program/browser.ts';
import { makeFiles } from '../../../src/program/files/files.ts';
import type { Patience } from '../../../src/program/files/item.ts';
import { textIn } from '../../../src/program/messages.ts';
import type { Files, Script } from '../../../src/program/seams.ts';
import { Name } from '../../../src/shared/answer.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';
import type { Fact } from '../../../src/shared/facts.ts';
import type { JobId, TabId } from '../../../src/shared/names.ts';
import { until } from '../../harness/outside.ts';

/** What a test asserts must not depend on how fast the computer is, so these are far apart from each other. */
const PATIENCE: Patience = { listMs: 300, lookMs: 20, dangerMs: 300, releaseMs: 300, placeMs: 300 };

export interface TestScript extends Script {
  readonly facts: Fact[];
  readonly folder: string;
  stop(): void;
}

export class StandIn {
  readonly home: string;
  /** The person's folder. */
  readonly saved: string;
  readonly downloads: string;
  readonly files: Files;
  /** What Playwright was told. */
  readonly told: string[] = [];
  readonly cancelled: number[] = [];
  readonly users = new Map<TabId, TestScript>();
  readonly #scripts: TestScript[] = [];
  readonly #context = new EventEmitter();
  readonly #list = new Map<number, JsonObject>();
  readonly #listeners: ((event: TabEvent) => void)[] = [];
  #count = 0;

  /** `leftBehind` is what an earlier program left among the copies, with its age in hours. */
  constructor(
    t: TestContext,
    { vivaldi = false, patience = PATIENCE, leftBehind = {} as Readonly<Record<string, number>> } = {},
  ) {
    this.home = mkdtempSync(path.join(tmpdir(), 'tabctl-files-'));
    process.env['TABCTL_HOME'] = this.home;
    this.saved = path.join(this.home, 'person');
    this.downloads = path.join(this.home, 'coming');
    mkdirSync(this.saved);
    if (Object.keys(leftBehind).length) mkdirSync(this.downloads);
    for (const [name, hours] of Object.entries(leftBehind)) {
      const file = path.join(this.downloads, name);
      const then = Date.now() / 1000 - hours * 3600;
      writeFileSync(file, 'a copy');
      utimesSync(file, then, then);
    }
    // As at the end of every script. A copy that is still being made would come into the folder while it is removed.
    t.after(async () => {
      await Promise.all(this.#scripts.map((script) => this.files.over(script)));
      rmSync(this.home, { recursive: true, force: true });
    });
    const browser: Partial<Browser> = {
      hello: { profile: 'p', vivaldi, userAgent: '', extension: '', version: '', front: true },
      context: this.#context as unknown as Browser['context'],
      downloads: this.downloads,
      tabOf: (page) => page as unknown as TabId,
      onEvent: (listener) => {
        this.#listeners.push(listener);
        return () => {};
      },
      call: async (_, give) => this.#api(give as { name: string; args: [JsonObject | number] }) as never,
      downloadStarted: (tab, { guid }) => this.told.push(`${guid} in ${tab}`),
      downloadEnded: (guid, complete) => this.told.push(`${guid} ${complete ? 'complete' : 'not complete'}`),
      guidOf: (download) => (download as unknown as { guid?: string } | undefined)?.guid,
    };
    this.files = makeFiles(
      {
        browser: browser as Browser,
        userOf: (tab) => this.users.get(tab),
        nameOf: (tab) => Name.tab('mac/chrome', tab),
        isSecret: () => false,
        gives: () => {},
        secret: () => {},
      },
      patience,
    );
  }

  #api({ name, args: [what] }: { name: string; args: [JsonObject | number] }): JsonObject[] {
    if (name === 'downloads.cancel') this.cancelled.push(what as number);
    if (name !== 'downloads.search') return [];
    const [[key, value] = []] = Object.entries(what);
    return [...this.#list.values()].filter((item) => item[key ?? ''] === value);
  }

  say(event: TabEvent): void {
    for (const listener of this.#listeners) listener(event);
  }

  script(...tabs: number[]): TestScript {
    const stopping = new AbortController();
    const job = `job${++this.#count}` as JobId;
    const facts: Fact[] = [];
    const script = {
      job,
      facts,
      folder: path.join(this.home, 'files', job),
      stopped: stopping.signal,
      tell: (fact: Fact) => facts.push(fact),
      stop: () => stopping.abort(Error('stopped')),
    };
    this.#scripts.push(script);
    for (const tab of tabs) this.users.set(tab as TabId, script);
    return script;
  }

  /** The page's word for it. */
  announce(tab: number, url: string, name = 'report.txt'): Download {
    const guid = `guid${++this.#count}`;
    this.say({ on: 'pageDownload', tab: tab as TabId, guid, url, name });
    return { guid } as unknown as Download;
  }

  /** The browser's list has a new one. Until its file is there, it is as in a browser that has just begun. */
  list(url: string, more: JsonObject = {}): number {
    const id = ++this.#count;
    const filename = path.join(this.saved, `saved-${id}.txt`);
    const item = { id, url, finalUrl: url, filename, state: 'in_progress', danger: 'safe', bytesReceived: 0, ...more };
    this.#list.set(id, item);
    this.say({ on: 'download', item, created: true });
    return id;
  }

  /** Both, one directly after the other, as browsers do. */
  begin(tab: number, url: string, name?: string): { id: number; download: Download } {
    const download = this.announce(tab, url, name);
    return { download, id: this.list(url) };
  }

  change(id: number, more: JsonObject, tell = true): void {
    const item = { ...this.#list.get(id), ...more };
    this.#list.set(id, item);
    if (tell) this.say({ on: 'download', item, created: false });
  }

  /** The file is there and the browser says so. */
  complete(id: number, content: string, more: JsonObject = {}): void {
    writeFileSync(this.savedAt(id), content);
    const size = Buffer.byteLength(content);
    this.change(id, { state: 'complete', fileSize: size, bytesReceived: size, totalBytes: size, ...more });
  }

  savedAt = (id: number): string => textIn(this.#list.get(id) ?? {}, 'filename');

  /** The browser broke off a request, as it does when the answer is a file. The answer is known only when asked for. */
  breakOff(tab: number, url: string, answer: Promise<Pick<Response, 'status' | 'headers'>>): void {
    this.#context.emit('requestfailed', {
      isNavigationRequest: () => true,
      failure: () => ({ errorText: 'net::ERR_ABORTED' }),
      frame: () => ({ page: () => tab }),
      response: () => answer,
      url: () => url,
    });
  }

  /** Everything in tabctl's own folders. */
  ours(): string[] {
    return readdirSync(this.home, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && !entry.parentPath.startsWith(this.saved))
      .map((entry) => path.join(entry.parentPath, entry.name));
  }
}

export const read = (file: string): string => readFileSync(file, 'utf8');
/** The facts of one kind, without what is the same in all. */
export const about = (script: TestScript): string[] =>
  script.facts.map((fact) =>
    'why' in fact && typeof fact.why === 'object' ? `${fact.is}: ${JSON.stringify(fact.why)}` : fact.is,
  );
export const told = (script: TestScript, is: RegExp): Promise<string> =>
  until('the script to be told', () => about(script).find((fact) => is.test(fact)));
