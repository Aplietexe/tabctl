import type { Download, Page } from 'playwright-core';
import { Name } from '../../shared/answer.ts';
import type { TabId } from '../../shared/names.ts';
import type { Browser } from '../browser.ts';
import { type KnowsPages, sayer } from '../of-tab.ts';
import { kindOf } from '../relay/inside.ts';
import type { Login } from '../seams.ts';
import { callBrowser, type Here, tabIn, tabsIn } from './chrome.ts';
import { textOf } from './code.ts';
import type { Look, Tools } from './names.ts';
import type { Script } from './script.ts';
import { idleFor } from './shelf.ts';
import type { Shelf } from './shelf.ts';

export interface Around extends KnowsPages {
  readonly browser: Browser;
  readonly labels: Promise<readonly string[]>;
  readonly shelf: Shelf;
  readonly login: Login;
  give(script: Script, file: Download | string): Promise<string>;
  use(script: Script, tab: TabId): Promise<Page>;
  make(script: Script): Promise<Page>;
  close(script: Script, tab: TabId): Promise<void>;
  load(script: Script, page: Page, url: string): Promise<void>;
  look(script: Script, page: Page, wanted: Look): Promise<string>;
  usedBy(script: Script, tab: TabId): string | undefined;
  note(script: Script, values: readonly unknown[]): void;
  keep(tab: TabId, idle: ReturnType<typeof idleFor>): void;
  markSecret(script: Script, tab: TabId): void;
}

export function toolsFor(around: Around): Tools {
  const { browser, secrets, shelf } = around;
  const tabOf = (page: Page): TabId => {
    const tab = browser.tabOf(page);
    if (tab === undefined) throw new Error('This tab is closed.');
    return tab;
  };
  const hereOf = async ({ order: { at } }: Script): Promise<Here> => ({ at, labels: await around.labels });
  return {
    open: async (script, url, { pastWarning }) => {
      const page = await around.make(script);
      try {
        if (pastWarning) {
          const tab = tabOf(page);
          script.setups.note(page, 'past warning', await browser.pastWarning(tab, url));
          script.tell({ about: 'window', is: 'past warning', tab: Name.tab(script.order.at, tab) });
        }
        await around.load(script, page, url);
      } catch (error) {
        const tab = browser.tabOf(page);
        if (tab !== undefined && page.url() === 'about:blank') await around.close(script, tab).catch(() => {});
        throw error;
      }
      return page;
    },
    look: (script, page, wanted) => around.look(script, page, wanted),
    tab: async (script, name) => {
      const { at } = script.order;
      const tab = tabIn(name, await hereOf(script));
      if (tab !== undefined) return around.use(script, tab);
      throw new Error(
        `${JSON.stringify(textOf(name))} is not the name of a tab in ${at}. Such names look like "${at}:812". tabs() lists the ones that are open.`,
      );
    },
    tabs: async (script) => {
      const all = await browser.call('tabs', {});
      return all.map(({ id, url, title, active, agents }) => {
        const job = around.usedBy(script, id);
        const say = sayer(around, id);
        return {
          id: `${script.order.at}:${id}`,
          ...(say ? { url: say(url), title: say(title) } : { secret: true }),
          ...(active && !agents && { active }),
          ...(agents && { agents }),
          ...(job !== undefined && { usedBy: job }),
        };
      });
    },
    chrome: async (script, name, args) => {
      const here = await hereOf(script);
      for (const tab of tabsIn(args, here)) if (around.isSecret(tab)) script.secretTabs.add(tab);
      return callBrowser(around, here, name, args);
    },
    login: (script, page, name) => around.login.login(script, page, name),
    give: (script, file) => {
      if (typeof file !== 'string' && !isDownload(file))
        throw new TypeError('give() wants a download, or the path of a file on the machine of the browser.');
      return around.give(script, file);
    },
    secret: (script, what) => {
      if (typeof what === 'string') return secrets.mark(what);
      around.markSecret(script, tabOf(what));
    },
    keep: (_, page, hours) => around.keep(tabOf(page), idleFor(hours)),
    store: (script) => shelf.store(script),
    log: (script, values) => around.note(script, values),
  };
}

const isDownload = (value: unknown): value is Download =>
  typeof value === 'object' && value !== null && kindOf(value) === 'Download';
