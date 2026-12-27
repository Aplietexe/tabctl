// What stands in for the core in these checks: one script that uses all tabs, and hears what is told.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import type { Page } from 'playwright-core';
import { makeFiles } from '../../../src/program/files/files.ts';
import { openWindows } from '../../../src/program/windows/windows.ts';
import type { Files, Script, Windows } from '../../../src/program/seams.ts';
import type { Fact } from '../../../src/shared/facts.ts';
import type { WindowFact } from '../../../src/shared/facts/window.ts';
import type { JobId, TabId } from '../../../src/shared/names.ts';
import type { Options } from '../../harness/browser.ts';
import { until } from '../../harness/outside.ts';
import { oneWorld, type World } from '../browser-side/start.ts';

export { KIND, LIMIT, SLOWER, VIVALDI } from '../browser-side/start.ts';

export interface WindowsWorld extends World {
  readonly told: Fact[];
  /** Files that go to the agent. */
  readonly given: string[];
  windows: Windows;
  files: Files;
  readonly script: Script;
  tabOf(page: Page): TabId;
  /** The fact of this kind that was told of this tab, `count` of them. */
  fact<I extends WindowFact['is']>(page: Page, is: I, count?: number): Promise<Extract<WindowFact, { is: I }>[]>;
  factsOf(tab: TabId): WindowFact[];
}

export function windowsWorld(options?: Options): WindowsWorld {
  const told: Fact[] = [];
  const given: string[] = [];
  const ready = (world: World): void => {
    const { browser, test } = world.agent;
    process.env['TABCTL_HOME'] = test.home;
    const script: Script = {
      job: 'check' as JobId,
      stopped: new AbortController().signal,
      tell: (fact) => void told.push(fact),
    };
    const around = {
      browser,
      userOf: () => script,
      nameOf: (tab: TabId) => ({ name: String(tab) }) as never,
      isSecret: () => false,
      secret: () => {},
      gives: (_: Script, path: string) => void given.push(path),
    };
    const files = makeFiles(around);
    const factsOf = (tab: TabId): WindowFact[] =>
      told.filter((fact): fact is WindowFact => fact.about === 'window' && nameIs(fact.tab, tab));
    Object.assign(world, {
      told,
      given,
      script,
      windows: openWindows(around, files),
      files,
      factsOf,
      tabOf: (page: Page) => browser.tabOf(page),
      fact: (page: Page, is: WindowFact['is'], count = 1) =>
        until(`"${is}" is told`, () => {
          const facts = factsOf(browser.tabOf(page)!).filter((fact) => fact.is === is);
          return facts.length >= count ? facts : null;
        }),
    });
  };
  return oneWorld(undefined, ready, options) as WindowsWorld;
}
const nameIs = (name: unknown, tab: TabId): boolean => (name as { name: string }).name === String(tab);

/** The words in a PDF, read by a program that has nothing to do with the browser. */
export function wordsOf(fact: Extract<WindowFact, { is: 'printed' }>): string {
  if (typeof fact.pdf === 'string') return fact.pdf;
  const { path } = fact.pdf.known;
  if (readFileSync(path).subarray(0, 5).toString() !== '%PDF-') return 'not a PDF';
  return execFileSync('pdftotext', ['-layout', path, '-']).toString().replace(/\s+/g, ' ').trim();
}
