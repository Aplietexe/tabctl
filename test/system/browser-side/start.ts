// What the checks of the browser side share: a browser with the test itself as the program, and pages that tell the
// server what happened to them.
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, type TestContext } from 'node:test';
import type { Page } from 'playwright-core';
import type { BrowserKind, TabId } from '../../../src/shared/names.ts';
import { type Agent, startAgent } from '../../harness/agent.ts';
import type { Options } from '../../harness/browser.ts';
import type { Entry } from '../../harness/gate.ts';
import { fits } from '../../harness/imitation-log.ts';
import { until } from '../../harness/outside.ts';
import { LIMIT } from '../../harness/patience.ts';
import { note, recordFailures } from '../../harness/record.ts';
import { Site } from '../../site/server.ts';

export const KIND: BrowserKind = process.env['TABCTL_TEST_BROWSER'] === 'vivaldi' ? 'vivaldi' : 'chrome';
export const VIVALDI = KIND === 'vivaldi';
export { LIMIT, SOON_MS, SLOWER } from '../../harness/patience.ts';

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
  const first = site.url(front);
  let count = 0;
  const here: World = {
    site,
    agent: await startAgent(KIND, { ...options, url: first }),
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
  // In Vivaldi connecting to the first tab while its address is still empty can leave it blank forever.
  const loaded = `chrome.tabs.query({ status: 'complete' }).then(all => all.some(tab => tab.url === ${JSON.stringify(first)}))`;
  await until('the first page has loaded', async () => (await here.inExtension(loaded)) === true);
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

/** In our extension: which window got the focus, and which one the extension asked for. */
const WATCH_FOCUS = `(() => {
  globalThis.testSaw = [];
  const saw = (what) => void testSaw.push([Date.now(), what]);
  chrome.windows.onFocusChanged.addListener((window) => saw('the focus is in window ' + window));
  const { update } = chrome.windows;
  chrome.windows.update = (window, change) => {
    saw('update ' + window + ' ' + JSON.stringify(change));
    const done = update.call(chrome.windows, window, change);
    done.then((now) => saw('updated ' + window + ', focused: ' + now.focused), (error) => saw(String(error)));
    return done;
  };
})()`;
async function noteFocus(here: World): Promise<void> {
  const saw = (await here.inExtension('globalThis.testSaw')) as readonly [number, string][] | undefined;
  for (const [t, what] of saw ?? []) note('focus', what, t);
}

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
  const opened: Page[] = [];
  before(async () => {
    Object.defineProperties(here, Object.getOwnPropertyDescriptors(await world(front, options)));
    await here.inExtension(WATCH_FOCUS);
    const { open } = here.agent;
    here.agent.open = async (url) => {
      const page = await open(url);
      opened.push(page);
      return page;
    };
    ready?.(here);
  }, LIMIT);
  beforeEach(() => void (opened.length = 0));
  recordFailures(
    () => here.agent?.test,
    async () => {
      await noteFocus(here).catch(() => {});
      const windows = `chrome.windows.getAll({ populate: true }).then((all) => all.map(({ id, focused, state, type, tabs }) =>
        [id, focused, state, type, tabs.length, tabs.find((tab) => tab.active)?.url].join()).join(' '))`;
      // When keys or clicks went astray, another app may have been there.
      const inFront = () =>
        here.agent.test.display.hands.appsInFront(() => new Promise((later) => setTimeout(later, 300)));
      const said = [await here.inExtension(windows), await inFront().catch(() => null)].map((one) =>
        JSON.stringify(one),
      );
      return `windows: ${said[0]}\nin front: ${said[1]}`;
    },
  );
  // What a failed test leaves behind makes the next ones slow, or fail too.
  afterEach(async (test) => {
    if (!(test as TestContext).passed) await Promise.all(opened.map((page) => page.close().catch(() => {})));
  }, LIMIT);
  after(async () => {
    here.site?.stop();
    const log = here.agent?.test.host.log() ?? [];
    await here.agent?.test.stop();
    likeTheImitation(log);
  });
  return here;
}
