// The least that stands between a test and tabctl's browser side: what the core would decide, in the simplest form. An
// agent's window is connected as it opens, and a question gets "no" unless the test says otherwise.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright-core';
import { type Browser, openBrowser, type TabEvent } from '../../src/program/browser.ts';
import { Channel, NoReply, type Passed } from '../../src/program/channel.ts';
import type { BrowserKind, TabId } from '../../src/shared/names.ts';
import { type Options, TestBrowser } from './browser.ts';
import { until } from './outside.ts';
import { PATIENCE_MS } from './patience.ts';

export interface Agent {
  readonly browser: Browser;
  readonly test: TestBrowser;
  readonly events: TabEvent[];
  readonly log: Passed[];
  /** A new tab, as `open(url)` in a script. */
  open: (url: string) => Promise<Page>;
  /** Who answers questions. Null: nobody, until the test does. */
  answers: ((event: TabEvent & { on: 'question' }) => boolean | 'scripts') | null;
}

/** The program's part in the test's own process. Again for each program that the browser starts. */
export async function takeOver(test: TestBrowser): Promise<Agent> {
  const log: Passed[] = [];
  const coming = path.join(test.home, 'coming');
  mkdirSync(coming, { recursive: true });
  const open = async (tries: number): Promise<Browser> => {
    const pipe = await test.host.program();
    const channel = new Channel(pipe, pipe, (passed) => log.push(passed));
    pipe.resume();
    try {
      return await openBrowser(channel, coming);
    } catch (error) {
      // A browser that is still starting can take longer to answer. The program ends then, and the browser starts another.
      if (!(error instanceof NoReply) || tries === 1) throw error;
      pipe.destroy();
      return open(tries - 1);
    }
  };
  const browser = await open(4);
  const events: TabEvent[] = [];
  const agents = new Set<TabId>();
  const agent: Agent = {
    browser,
    test,
    events,
    log,
    answers: () => false,
    open: async (url) => {
      const tab = await browser.create();
      agents.add(tab);
      const page = await browser.connect(tab, 'agents');
      page.context().setDefaultTimeout(PATIENCE_MS);
      await page.goto(url);
      return page;
    },
  };
  browser.onEvent((event) => {
    events.push(event);
    if (event.on === 'made') agents.add(event.tab);
    if (event.on === 'popup') {
      const own = agents.has(event.opener);
      if (own) agents.add(event.tab);
      browser.connect(event.tab, own ? 'agents' : 'person').catch(() => {});
    }
    // As the core does for whoever has the tab. Playwright waits in silence, and nobody else would connect it again.
    if (event.on === 'cut' || event.on === 'lost')
      browser.connect(event.tab, agents.has(event.tab) ? 'agents' : 'person').catch(() => {});
    if (event.on === 'question') {
      const answer = agent.answers?.(event);
      if (answer === 'scripts') browser.offer(event.tab, event.question.id);
      else if (answer !== undefined) void browser.answer(event.tab, event.question.id, answer);
    }
  });
  return agent;
}

export async function startAgent(kind: BrowserKind, options: Options = {}): Promise<Agent> {
  return takeOver(await TestBrowser.start(kind, options));
}

export async function firstPage({ browser }: Agent, url: string): Promise<void> {
  // In Vivaldi connecting to the first tab while its address is still empty can leave it blank forever.
  await until('the first page has loaded', async () =>
    (await browser.call('tabs', {})).some((tab) => tab.complete && tab.url === url),
  );
}
