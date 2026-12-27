import type { Page } from 'playwright-core';
import { describe } from '../look/page.ts';
import type { Read } from '../look/read.ts';
import { view } from '../look/view.ts';
import type { View } from '../look/view.ts';
import { pageFacts } from '../page/facts.ts';
import type { PageFacts } from '../page/facts.ts';
import { hiddenTexts } from '../page/hidden.ts';
import type { Clean } from '../shared/answer.ts';
import type { Browser } from './browser.ts';
import type { Look } from './scripts/names.ts';

const LONGEST = 120_000;
/** For what frames of other sites have closed. A box that asks who is there can be in one. */
const OTHERS = 10_000;

export interface Seen {
  readonly view: View;
  readonly facts: PageFacts;
}

export async function read(browser: Browser, page: Page, clean: Clean, timeout = LONGEST): Promise<Seen> {
  const tab = browser.tabOf(page);
  if (tab === undefined) throw new Error('This tab is closed.');
  await browser.openClosed(page.mainFrame(), OTHERS).catch(() => {});
  // Playwright gives references for what is there now, and finds them again only for the view it made last.
  const [[snapshot, facts], hidden] = await Promise.all([
    page
      .locator('body')
      .ariaSnapshot({ mode: 'ai', timeout })
      // After it: a field is known by its reference.
      .then(async (seen) => [seen, await browser.read(tab, pageFacts)] as const),
    browser.read(tab, hiddenTexts),
  ]);
  const [main = { status: undefined, isPdf: false, values: [], pictures: [] }] = facts;
  const all: PageFacts = {
    ...main,
    values: facts.flatMap(({ values }) => values),
    pictures: facts.flatMap(({ pictures }) => pictures),
  };
  return { facts: all, view: view(snapshot, { clean, hidden: hidden.flat(), values: all.values }) };
}

export async function shown(
  page: Page,
  { view: seen, facts }: Seen,
  wanted: Look,
  { clean, isSecret }: { readonly clean: Clean; readonly isSecret: boolean },
): Promise<Read> {
  return describe({ title: await page.title(), address: page.url(), isSecret, ...facts }, seen, wanted, clean);
}
