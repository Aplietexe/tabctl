// What the checks of the browser side share: a browser with the test itself as the program, and pages that tell the
// server what happened to them.
import assert from 'node:assert/strict';
import { after, afterEach, before, type TestContext } from 'node:test';
import type { Page } from 'playwright-core';
import type { BrowserKind, TabId } from '../../../src/shared/names.ts';
import { type Agent, startAgent } from '../../harness/agent.ts';
import type { Options } from '../../harness/browser.ts';
import type { Entry } from '../../harness/gate.ts';
import { fits } from '../../harness/imitation-log.ts';
import { until } from '../../harness/outside.ts';
import { Site } from '../../site/server.ts';

export const KIND: BrowserKind = process.env['TABCTL_TEST_BROWSER'] === 'vivaldi' ? 'vivaldi' : 'chrome';
export const VIVALDI = KIND === 'vivaldi';
/** For each check. Only what is broken takes this long. The Windows and the macOS for tests are several times slower. */
export const LIMIT = { timeout: process.platform === 'linux' ? 20_000 : 60_000 };

export interface World {
  agent: Agent;
  readonly site: Site;
  /** A new name for a page, so that no check sees what another left behind. */
  name(): string;
  /** A tab of the person's, not in front, opened as by hand. */
  persons(path: string): Promise<TabId>;
  /** Runs in our extension, to do or see what tabctl did not. */
  inExtension(expression: string): Promise<unknown>;
}

export async function world(front: string, options: Options = {}): Promise<World> {
  const site = await Site.start();
  let count = 0;
  const here: World = {
    site,
    agent: await startAgent(KIND, { ...options, url: site.url(front) }),
    name: () => `page${++count}`,
    persons: async (path) => {
      const url = JSON.stringify(site.url(path));
      const window = `(await chrome.windows.getAll({ windowTypes: ['normal'] }))[0].id`;
      const make = `(async () => (await chrome.tabs.create({ windowId: ${window}, active: false, url: ${url} })).id)()`;
      const id = Number(await here.inExtension(make)) as TabId;
      const complete = `chrome.tabs.get(${id}).then(({ status, url }) => status === 'complete' && url !== '')`;
      await until('the tab has loaded', async () => (await here.inExtension(complete)) === true);
      return id;
    },
    inExtension: async (expression) => {
      const worker = await here.agent.test.worker();
      try {
        return await worker.run(expression);
      } finally {
        worker.close();
      }
    },
  };
  return here;
}

/** Of a page, in a second. In a tab that the browser does not draw it is one or two, or none. */
export const drawings = async (page: Page): Promise<number> =>
  Number(
    await page.evaluate(`new Promise((done) => {
      let count = 0;
      const draw = () => { count++; requestAnimationFrame(draw); };
      draw();
      setTimeout(() => done(count), 1000);
    })`),
  );

/** What the core's tests take for granted about browsers, held against what this one did. */
function likeTheImitation(log: readonly Entry[]): void {
  // Each program counts from one. The last words of one can come after the first of the next.
  const before = new Set<TabId>();
  for (const all of Map.groupBy(log, ({ gate }) => gate).values()) {
    for (const wrong of fits(all, before)) {
      const [, kind = '', number] = /^(reply|event) (\d+)/.exec(wrong) ?? [];
      const at = all.findIndex(({ message }) => (message as { [kind: string]: unknown })[kind] === Number(number));
      const around = all
        .slice(Math.max(0, at - 25), at + 1)
        .map(({ message }) => JSON.stringify(message).slice(0, 200));
      assert.fail(`${wrong}\nWhat passed before it:\n${around.join('\n')}`);
    }
    for (const { message } of all)
      if ('op' in message && message.op === 'attach') before.add(message.give['tab'] as TabId);
  }
}

/** One browser for a whole file. `front`: the page that the person looks at. `ready`: for what needs the browser first. */
export function oneWorld(front = 'form.html?page=person', ready?: (here: World) => void, options?: Options): World {
  const here = {} as World;
  let logged = 0;
  // the first start on a new Windows takes half a minute
  before(
    async () => {
      Object.defineProperties(here, Object.getOwnPropertyDescriptors(await world(front, options)));
      ready?.(here);
    },
    { timeout: 120_000 },
  );
  afterEach(async (test) => {
    if (!here.agent) return;
    const { log, events } = here.agent;
    if (!(test as TestContext & { passed?: boolean }).passed) {
      const telling = log
        .slice(logged)
        .filter(({ kind, method = '' }) => kind !== 'reply' && !/creencast/.test(method));
      const words = here.agent.test.host.log().flatMap(({ message }) => ('error' in message ? [message] : []));
      const lines = telling.slice(-60).map(({ to, kind, tab, method, id }) => {
        const why = kind === 'refusal' ? `: ${words.findLast(({ reply }) => reply === id)?.error}` : '';
        return `${to[0]} ${tab ?? ''} ${method ?? kind}${why}`;
      });
      console.log(
        `${lines.join('\n')}\nevents: ${events
          .slice(-15)
          .map((event) => JSON.stringify(event))
          .join('\n')}`,
      );
      const windows = `chrome.windows.getAll({ populate: true }).then((all) => all.map(({ id, focused, state, type, tabs }) =>
        [id, focused, state, type, tabs.length, tabs.find((tab) => tab.active)?.url].join()).join(' '))`;
      console.log('windows:', await here.inExtension(windows).catch(String), here.agent.test.errors());
      // When keys or clicks went astray, another app may have been there.
      const inFront = await here.agent.test.display.hands
        .appsInFront(() => new Promise((later) => setTimeout(later, 300)))
        .catch(String);
      console.log('in front:', inFront);
    }
    logged = log.length;
  });
  after(async () => {
    here.site?.stop();
    const log = here.agent?.test.host.log() ?? [];
    await here.agent?.test.stop();
    likeTheImitation(log);
  });
  return here;
}
