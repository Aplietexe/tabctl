// Every sentence that agents read about what happened. A fact says what is known, pending or unknown in its type; say()
// puts it into words. An agent must understand from the sentence alone what happened and what it can do next.
import { line, listed } from './answer.ts';
import type { Draft } from './answer.ts';
import { sayCall } from './facts/call.ts';
import type { CallFact } from './facts/call.ts';
import { sayFile } from './facts/file.ts';
import type { FileFact } from './facts/file.ts';
import { sayJob } from './facts/job.ts';
import type { JobFact } from './facts/job.ts';
import { sayLogin } from './facts/login.ts';
import type { LoginFact } from './facts/login.ts';
import { sayMachine } from './facts/machine.ts';
import type { MachineFact } from './facts/machine.ts';
import { sayPage } from './facts/page.ts';
import type { PageFact } from './facts/page.ts';
import { sayTab } from './facts/tab.ts';
import type { TabFact } from './facts/tab.ts';
import { sayWindow } from './facts/window.ts';
import type { WindowFact } from './facts/window.ts';

export type { CallFact, FileFact, JobFact, LoginFact, MachineFact, PageFact, TabFact, WindowFact };
export type Fact = TabFact | JobFact | CallFact | MachineFact | PageFact | WindowFact | FileFact | LoginFact;

export function say(fact: Fact): readonly Draft[] {
  switch (fact.about) {
    case 'tab':
      return sayTab(fact);
    case 'job':
      return sayJob(fact);
    case 'machine':
      return sayMachine(fact);
    case 'call':
      return sayCall(fact);
    case 'page':
      return sayPage(fact);
    case 'window':
      return sayWindow(fact);
    case 'file':
      return sayFile(fact);
    case 'login':
      return sayLogin(fact);
  }
}

/** A page can cause as many of these as it likes, so an answer has the first few of each kind and the number of the others. */
const MOST = 8;
const CAUSED_BY_PAGE = {
  question: 'questions of pages',
  'field refused': 'refused fields',
  'refused by server': 'requests the server refused',
  'request failed': 'requests that failed',
  'read while loading': 'pages that were not finished when your script read them',
  window: 'things that pages asked the browser for',
  'aside failed': 'errors in what your script did not wait for',
  'left under way': 'things that were still under way when your script ended',
  file: 'things about downloads',
} as const;

type Kind = keyof typeof CAUSED_BY_PAGE;
const isKind = (is: string): is is Kind => Object.hasOwn(CAUSED_BY_PAGE, is);

/** All facts of one answer, in their order. */
export function sayAll(facts: readonly Fact[]): readonly Draft[] {
  const counts = new Map<Kind, number>();
  const groups = Map.groupBy(facts, (fact, i) => {
    if (fact.is !== 'refused by server' && fact.is !== 'request failed') return i;
    const { method, url } = fact.request;
    const reason = fact.is === 'refused by server' ? [fact.status, fact.says] : [fact.arrived, fact.error];
    return JSON.stringify([fact.tab.written(), fact.closed, method, url, ...reason]);
  });
  const drafts = [...groups.values()].flatMap((group) => {
    const fact = group[0]!;
    const kind = fact.about === 'window' || fact.about === 'file' ? fact.about : fact.is;
    if (!isKind(kind)) return say(fact);
    const count = (counts.get(kind) ?? 0) + 1;
    if (count > MOST) {
      counts.set(kind, count + group.length - 1);
      return [];
    }
    counts.set(kind, count);
    if (fact.about === 'page' && group.length > 1) return sayPage(fact, group.length);
    return say(fact);
  });
  const left = [...counts].filter(([, count]) => count > MOST);
  if (!left.length) return drafts;
  const kinds = left.map(([kind, count]) => line`${count - MOST} ${CAUSED_BY_PAGE[kind]}`);
  return [...drafts, line`Left out here, because there were too many: ${listed(kinds, kinds.length)}.`];
}
