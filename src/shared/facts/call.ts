// What became of a call before it reached a browser, or on its way back. The connector says these.
import { Exact, line, PageText, Typed } from '../answer.ts';
import type { Draft, Name, Said } from '../answer.ts';
import { list } from './common.ts';

export type CallFact = { readonly about: 'call' } &
  /** What the agent gave cannot be meant. `such` is a name that would do. */
  (
    | { readonly is: 'no script' }
    | {
        readonly is: 'no browser name';
        readonly given: string;
        readonly such: Name;
        readonly machines: readonly Name[];
      }
    | { readonly is: 'no tab name'; readonly given: string; readonly such: Name }
    /** Of the tab to continue in and the browser to start in. As the agent wrote them. */
    | { readonly is: 'two browsers'; readonly tab: string; readonly on: string }
    | { readonly is: 'no job name'; readonly given: string }
    | { readonly is: 'no list of files' }
    | { readonly is: 'no such file'; readonly path: string }
    /** No profile there has the extension. `setup` is the command that says what to do. */
    | { readonly is: 'no extension yet'; readonly machine: Name; readonly setup: string }
    | { readonly is: 'not opened'; readonly browser: Name; readonly error: string }
    | { readonly is: 'interrupted before' }
    | { readonly is: 'files not sent'; readonly machine: Name; readonly error: string }
    /** It took longer than a call may, and goes on. */
    | {
        readonly is: 'takes longer';
        readonly machine: Name;
        readonly job: Name;
        readonly what: 'sending files' | 'waiting' | 'fetching files';
      }
    /** Before the answer came. The program that knows more comes back with the browser. */
    | { readonly is: 'browser closed'; readonly browser: Name; readonly job: Name }
    /** Comes first when nothing else of tabctl does, so that the mark is known before any text of a page. */
    | { readonly is: 'answer' }
    | { readonly is: 'file'; readonly path: string }
    | { readonly is: 'file not fetched'; readonly path: string; readonly error: string; readonly job: Name }
    | { readonly is: 'not asked'; readonly machine: Name; readonly error: string }
    | { readonly is: 'failed'; readonly error: string }
  );

export function sayCall(fact: CallFact): readonly Draft[] {
  return [sentence(fact)];
}

function sentence(fact: CallFact): Said {
  switch (fact.is) {
    case 'no script':
      return line`Nothing was done, because there was no script. Give it as \`code\`.`;
    case 'no browser name':
      return line`Nothing was done. ${new PageText(fact.given)} is not the name of a browser. Such names look like "${fact.such}". Machines: ${list(fact.machines, 20)}. Browsers: chrome, vivaldi.`;
    case 'no tab name':
      return line`Your script did not run. ${new PageText(fact.given)} is not the name of a tab. Such names look like "${fact.such}". Leave out \`tab\` to start in a new one. To choose the browser for it, use \`on\`.`;
    case 'two browsers':
      return line`Your script did not run. \`tab\` is ${new PageText(fact.tab)} and \`on\` is ${new PageText(fact.on)}, which is another browser. To continue in that tab, leave out \`on\`. To start in a new one there, leave out \`tab\`.`;
    case 'no job name':
      return line`Nothing was done. ${new PageText(fact.given)} is not the name of a job. To see the recent ones, call with \`job\`: "list".`;
    case 'no list of files':
      return line`Your script did not run, because \`files\` was not a list of paths.`;
    case 'no such file':
      return line`Your script did not run. There is no file ${new Exact(fact.path)} on this machine.`;
    case 'no extension yet':
      return line`Your script did not run. No browser on ${fact.machine} has tabctl's extension yet. The person has to load it once. To see how, run in a shell on ${fact.machine}: ${new Typed(fact.setup)} setup`;
    case 'not opened':
      return line`Your script did not run. ${fact.browser} was closed and could not be opened: ${new PageText(fact.error)}.`;
    case 'interrupted before':
      return line`Your script did not run, because it was interrupted before it started.`;
    case 'files not sent':
      return line`Your script did not run, because its files could not be copied to ${fact.machine}: ${new PageText(fact.error)}.`;
    case 'takes longer':
      return line`${going(fact.what, fact.machine)} For the rest, call again with \`job\`: "${fact.job}".`;
    case 'browser closed':
      return line`${fact.browser} closed before the answer of your script came. If the script had begun, it has ended. For its notes and finished files, call with \`job\`: "${fact.job}". That opens the browser again.`;
    case 'answer':
      return line`From your script:`;
    case 'file':
      return line`File: ${new Exact(fact.path)}`;
    case 'file not fetched':
      return line`The file ${new Exact(fact.path)} is still on the other machine, because copying it failed: ${new PageText(fact.error)}. To try again, call with \`job\`: "${fact.job}".`;
    case 'not asked':
      return line`${fact.machine} could not be asked: ${new PageText(fact.error)}.`;
    case 'failed':
      return line`tabctl could not do this: ${new PageText(fact.error, 1000)}.`;
  }
}

function going(what: Extract<CallFact, { is: 'takes longer' }>['what'], machine: Name): Said {
  switch (what) {
    case 'sending files':
      return line`Your files are still on their way to ${machine}. Your script starts after that.`;
    case 'waiting':
      return line`There is no answer from ${machine} yet.`;
    case 'fetching files':
      return line`Your script is done, and its files are still on their way here.`;
  }
}
