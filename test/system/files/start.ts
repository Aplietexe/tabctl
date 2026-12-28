// What the checks of files share: scripts, as far as the part for files knows them, in a real browser.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before } from 'node:test';
import type { Page } from 'playwright-core';
import { makeFiles } from '../../../src/program/files/files.ts';
import type { Files, Script } from '../../../src/program/seams.ts';
import { Name, write } from '../../../src/shared/answer.ts';
import { type Fact, sayAll } from '../../../src/shared/facts.ts';
import type { BrowserKind, JobId, TabId } from '../../../src/shared/names.ts';
import { type Agent, firstPage, startAgent } from '../../harness/agent.ts';
import type { Options } from '../../harness/browser.ts';
import { until } from '../../harness/outside.ts';
import { LIMIT, PATIENCE_MS } from '../../harness/patience.ts';
import { recordFailures } from '../../harness/record.ts';
import { FileServer } from './server.ts';

export { LIMIT } from '../../harness/patience.ts';
export const KIND: BrowserKind = process.env['TABCTL_TEST_BROWSER'] === 'vivaldi' ? 'vivaldi' : 'chrome';
export const VIVALDI = KIND === 'vivaldi';

export interface TestScript extends Script {
  readonly facts: Fact[];
  /** What the agent reads. */
  said(): string;
  open(name: string, around?: boolean): Promise<Page>;
  stop(): void;
}

export interface World {
  agent: Agent;
  files: Files;
  server: FileServer;
  script(): TestScript;
  name(): string;
  /** Runs in our extension, to do what a person would. */
  inExtension(expression: string): Promise<unknown>;
  /** The person's Downloads folder. */
  saved(): string[];
  /** Everything in tabctl's own folders. */
  ours(): string[];
}

const filesIn = (folder: string): string[] =>
  existsSync(folder)
    ? readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name))
    : [];

export const read = (file: string): string => readFileSync(file, 'utf8');

export function oneWorld(options: Options = {}): World {
  const here = {} as World;
  before(async () => {
    const server = await FileServer.start();
    const url = options.url ?? server.page('person');
    const agent = await startAgent(KIND, { ...options, url });
    process.env['TABCTL_HOME'] = agent.test.home;
    const users = new Map<TabId, TestScript>();
    let count = 0;
    Object.assign(here, {
      agent,
      server,
      files: makeFiles({
        browser: agent.browser,
        userOf: (tab) => users.get(tab),
        nameOf: (tab) => Name.tab(`test/${KIND}`, tab),
        isSecret: () => false,
        gives: () => {},
        secret: () => {},
      }),
      name: () => `page${++count}`,
      script: () => {
        const stopping = new AbortController();
        const facts: Fact[] = [];
        const script: TestScript = {
          job: `job${++count}` as JobId,
          stopped: stopping.signal,
          facts,
          tell: (fact) => void facts.push(fact),
          said: () =>
            write(sayAll(facts), (text) => text)
              .map((part) => ('line' in part ? part.line : part.text))
              .join('\n'),
          stop: () => stopping.abort(Error('stopped')),
          open: async (name, around) => {
            const page = await agent.open(server.page(name, around));
            const tab = agent.browser.tabOf(page);
            if (tab !== undefined) users.set(tab, script);
            return page;
          },
        };
        return script;
      },
      inExtension: async (expression: string) => {
        const worker = await agent.test.worker();
        try {
          return await worker.run(expression);
        } finally {
          worker.close();
        }
      },
      saved: () => filesIn(path.join(agent.test.home, 'downloads')),
      ours: () => ['coming', 'files'].flatMap((folder) => filesIn(path.join(agent.test.home, folder))),
    } satisfies World);
    await firstPage(agent, url);
  }, LIMIT);
  recordFailures(() => here.agent?.test);
  after(async () => {
    here.server?.stop();
    await here.agent?.test.stop();
  });
  return here;
}

/** A click that starts a download, as scripts write it. */
export async function download(page: Page, selector: string) {
  const [made] = await Promise.all([page.waitForEvent('download', { timeout: PATIENCE_MS }), page.click(selector)]);
  return made;
}

/** The person's own tab, which tabctl does not hold, asks for the address. */
export async function personDownloads(here: World, address: string): Promise<void> {
  await here.inExtension(`(async () => {
    const [tab] = await chrome.tabs.query({ url: '*://localhost/page?page=person' });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, args: [${JSON.stringify(address)}],
      func: (href) => Object.assign(document.createElement('a'), { href, download: '' }).click() });
  })()`);
}

export const completeIn = (here: World, content: string | RegExp): Promise<string> =>
  until(`a file with ${String(content)} in the person's folder`, () =>
    here.saved().find((file) => !file.endsWith('.crdownload') && read(file).search(content) === 0),
  );
