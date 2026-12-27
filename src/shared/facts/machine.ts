// Browsers, machines and versions: whether a script can run there at all.
import { Exact, line, PageText, Typed } from '../answer.ts';
import type { Draft, Name, Said } from '../answer.ts';
import { list } from './common.ts';

/** `Name.browser` also names machines, such as mac. */
export type MachineFact = { readonly about: 'machine' } &
  /** After the script was sent. Whether it runs is not known. */
  (
    | { readonly is: 'connection broke'; readonly machine: Name; readonly job: Name; readonly error: string }
    | { readonly is: 'not reached'; readonly machine: Name; readonly error: string; readonly others: readonly Name[] }
    | { readonly is: 'no such browser'; readonly asked: string; readonly browsers: readonly Name[] }
    | { readonly is: 'several browsers'; readonly asked: string; readonly browsers: readonly Name[] }
    | { readonly is: 'wait'; readonly machine: Name; readonly why: 'updating' | 'browser starting' }
    | {
        readonly is: 'other version';
        readonly machine: Name;
        readonly there: string;
        readonly here: string;
        readonly running: readonly Name[];
        /** The command of this machine, as a path: a shell need not know it by its name. */
        readonly update: string;
      }
    | { readonly is: 'updated'; readonly machine: Name; readonly version: string }
    | { readonly is: 'not updated'; readonly machine: Name; readonly why: NotUpdated }
    /** One machine that is not ready keeps all of them at their version. */
    | { readonly is: 'nothing updated'; readonly why: NotReady }
  );
export type NotReady =
  | { readonly is: 'running'; readonly jobs: readonly Name[] }
  | { readonly is: 'too slow'; readonly machine: Name }
  | { readonly is: 'error'; readonly machine: Name; readonly error: string };
type NotUpdated =
  | { readonly is: 'off' }
  | { readonly is: 'extension not back' }
  /** The connection broke after the order to switch. */
  | { readonly is: 'not known' }
  | { readonly is: 'error'; readonly error: string };

export function sayMachine(fact: MachineFact): readonly Draft[] {
  switch (fact.is) {
    case 'connection broke':
      return [
        line`The connection to ${fact.machine} broke: ${new PageText(fact.error)}. Your script may still be running there, so do not send it again. For its answer, call with \`job\`: "${fact.job}".`,
      ];
    case 'not reached':
      return [
        line`Your script did not run. ${fact.machine} could not be reached, so it may be off: ${new PageText(fact.error)}. ${available(fact.others)}`,
      ];
    case 'no such browser':
      return [
        line`Your script did not run. There is no browser ${new PageText(fact.asked)}. ${available(fact.browsers)}`,
      ];
    case 'several browsers':
      return [
        line`Your script did not run. ${new PageText(fact.asked)} can mean more than one browser. Give its full name: ${list(fact.browsers, 20)}.`,
      ];
    case 'wait':
      return [
        line`Your script did not run, because ${fact.why === 'updating' ? line`tabctl is being updated on ${fact.machine}` : line`the browser on ${fact.machine} has not finished starting`}. Send it again in a moment.`,
      ];
    case 'other version':
      return [
        line`Your script did not run. ${fact.machine} has version ${new Exact(fact.there)} of tabctl and this machine has ${new Exact(fact.here)}. To bring all machines to the same one, run in a shell: ${new Typed(fact.update)} update${fact.running.length ? line`. First wait for what still runs there: ${list(fact.running, 5)}` : ''}`,
      ];
    case 'updated':
      return [line`${fact.machine} has version ${new Exact(fact.version)} now.`];
    case 'not updated':
      return [line`${fact.machine} ${notUpdated(fact.why)}`];
    case 'nothing updated':
      return [line`Nothing was updated on any machine, ${notReady(fact.why)}`];
  }
}

const available = (browsers: readonly Name[]): Said =>
  browsers.length ? line`These can be used now: ${list(browsers, 20)}.` : line`No browser can be reached now.`;

function notReady(why: NotReady): Said {
  switch (why.is) {
    case 'running':
      return line`because scripts are still running. Wait for them or stop them, then run it again: ${list(why.jobs, 20)}`;
    case 'too slow':
      return line`because ${why.machine} did not answer in time. Run it again in a moment.`;
    case 'error':
      return line`because ${why.machine} was not ready: ${new PageText(why.error)}. Run it again when that is solved.`;
  }
}

function notUpdated(why: NotUpdated): Said {
  const later = 'Scripts sent there fail until you run the update again.';
  switch (why.is) {
    case 'off':
      return line`could not be reached, so it keeps its version. ${later}`;
    case 'extension not back':
      return line`has the new version, but its browser did not come back. It may be closed. If it is open, its developer mode or the extension is off, and only the person can turn that on.`;
    case 'not known':
      return line`got the order to switch and then the connection broke, so which version it has is not known. Run the update again.`;
    case 'error':
      return line`was not updated: ${new PageText(why.error)}. ${later}`;
  }
}
