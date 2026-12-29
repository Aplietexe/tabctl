// What became of a script. Nothing here says that it worked: that is for the script's own answer.
import { line, PageText, Shown, Span, Word } from '../answer.ts';
import type { Draft, Name, Said } from '../answer.ts';
import { list } from './common.ts';

export type JobFact = { readonly about: 'job' } &
  /** `rest` names the job with the notes seen so far, `job` without. */
  (
    | { readonly is: 'still running'; readonly job: Name; readonly rest: Name; readonly forMs: number }
    | {
        readonly is: 'stopped';
        readonly job: Name;
        readonly afterMs: number;
        readonly by: 'agent' | 'person';
        readonly pageCode?: readonly Name[] | undefined;
      }
    | { readonly is: 'already over'; readonly job: Name }
    | { readonly is: 'not known'; readonly job: Name }
    /** It waited, and the browser or tabctl ended before it was its turn. */
    | { readonly is: 'never ran'; readonly job: Name }
    /** The program that ran it is gone. */
    | {
        readonly is: 'lost';
        readonly job: Name;
        readonly why: 'restart' | 'blocked by a command';
        readonly startedAgoMs: number;
        readonly notes: number;
        readonly files: number;
      }
    | { readonly is: 'frozen'; readonly forMs: number; readonly at: ScriptLine | undefined }
    /** Without an error when the facts behind it say what was wrong. */
    | { readonly is: 'failed'; readonly error: string | Unsaid | undefined; readonly at: Failed }
    | { readonly is: 'returned nothing' }
    /** It came from a tab marked secret. `has`: how long the whole is. */
    | { readonly is: 'secret cut'; readonly shown: number; readonly has: number }
    /** It returned a text as bytes, with a password or something marked secret in it. */
    | { readonly is: 'bytes cleaned'; readonly name: string }
    /** It came from a tab marked secret, read from the disk after the program had ended. */
    | { readonly is: 'secret not kept' }
    | { readonly is: 'list'; readonly jobs: readonly Listed[] }
    /** Something that the script did not wait for, such as a timer. `event` when it was what a listener did. */
    | {
        readonly is: 'aside failed';
        readonly event: string | undefined;
        readonly error: string | Unsaid;
        readonly at: Failed;
      }
    /** The script ended before this did. `call`: such as page.click. */
    | {
        readonly is: 'left under way';
        readonly how: 'finished' | 'failed';
        readonly call: string;
        readonly at: ScriptLine | undefined;
        readonly became: Became;
      }
    | { readonly is: 'background' }
    | { readonly is: 'shared by all tabs'; readonly what: SharedByAll }
    /** Its tabs are offline, and their pages can see nothing of it but that requests fail. */
    | { readonly is: 'says online' }
  );
/**
 * `nothing`: it was called off before the page got a click or a key. `goes on`: it could not be called off. `in the page`:
 * code that the page runs.
 */
export type Became = 'nothing' | 'unknown' | 'goes on' | 'in the page';
/** What the browser can only change for all tabs, or for all of a process. */
export type SharedByAll = 'clock' | 'password' | 'time zone' | 'language' | 'speed' | 'network';
/** The text of an error can hold anything that a page marked secret shows. `call`: of Playwright's, such as page.click. */
export interface Unsaid {
  readonly kind: string;
  readonly call: string | undefined;
}
/** Without its words in what is kept on disk: they may hold a password. */
export interface ScriptLine {
  readonly number: number;
  readonly code: string | undefined;
  readonly offset?: number;
}
/** Where it failed. Only an Error knows that, and a script can throw anything. */
export type Failed = ScriptLine | 'threw no Error' | undefined;
export interface Listed {
  readonly job: Name;
  readonly state: 'running' | 'finished' | 'failed' | 'stopped' | 'lost in a restart' | 'never ran';
  readonly startedAgoMs: number;
  readonly tabs: readonly Name[];
  readonly lastNote: string | undefined;
}

const BECAME = {
  nothing: 'It was called off. Nothing was clicked or typed.',
  unknown: 'It was called off, and can have happened or not.',
  'goes on': 'It could not be called off, and can still happen.',
  'in the page': 'It was called off if it had not begun. Code that has begun in the page goes on there.',
} as const satisfies Readonly<Record<Became, string>>;

const INSTEAD = {
  clock:
    'The clock is shared by all tabs, so tabctl leaves it alone. For this page only: page.addInitScript() with a Date of your own, then load the page again.',
  'time zone':
    'The browser would change the time zone in other tabs too, also in those of the person, so tabctl leaves it alone. For this page only: page.addInitScript() with a Date and an Intl.DateTimeFormat of your own, then load the page again.',
  language:
    'The browser would change the language in other tabs too, also in those of the person, so tabctl leaves it alone. For what the server sends: await page.setExtraHTTPHeaders({"accept-language": "de"}). For what the page sees: page.addInitScript() with a navigator.language of your own. Then load the page again.',
  speed: 'The browser would slow down other tabs too, also those of the person, so tabctl leaves it alone.',
  network:
    'The browser would tell other tabs too that they are offline, also those of the person, so tabctl leaves it alone. For the tabs of this script: await context.setOffline(true), or the command Network.emulateNetworkConditionsByRule.',
  password:
    "That would apply to all tabs. For this page only: await page.setExtraHTTPHeaders({authorization: 'Basic ' + Buffer.from('name:password').toString('base64')})",
} as const satisfies Readonly<Record<SharedByAll, string>>;

function recovery(error: string): readonly Draft[] {
  if (error.includes('page.waitForEvent: Timeout') && error.includes('waiting for event "download"'))
    return [line`Check await tabs() for a new viewer tab before trying the download again.`];
  if (
    /locator resolved to <(?:input|button) [^>\n]*aria-hidden="true"/.test(error) &&
    error.includes('intercepts pointer events')
  )
    return [
      line`Another element covered a control marked aria-hidden. Look for its visible label or button. Use Enter in a form field only if you intend to submit.`,
    ];
  return [];
}

export function sayJob(fact: JobFact): readonly Draft[] {
  switch (fact.is) {
    case 'still running':
      return [
        line`Your script is still running after ${new Span(fact.forMs)}. For the rest, call again with \`job\`: "${fact.rest}". To end it, with \`stop\`: "${fact.job}".`,
      ];
    case 'stopped': {
      const where = fact.pageCode?.length ? line` in ${list(fact.pageCode, 5)}` : '';
      return [
        line`Job ${fact.job} was stopped after ${new Span(fact.afterMs)}${fact.by === 'person' ? ', because the person interrupted it' : ''}. What it had done by then stays done.`,
        ...(fact.pageCode
          ? [line`Code that started in the page may continue to run${where}. Check what changed before retrying.`]
          : []),
      ];
    }
    case 'already over':
      return [line`Job ${fact.job} was not running any more. For its answer, call with \`job\`: "${fact.job}".`];
    case 'not known':
      return [line`There is no job ${fact.job}. Answers are kept for a day. To see them, call with \`job\`: "list".`];
    case 'never ran':
      return [
        line`Job ${fact.job} never ran, because the browser or tabctl was closed or restarted before it began. To run it, send its script again.`,
      ];
    case 'lost':
      return [
        line`Job ${fact.job} ended without an answer, because ${fact.why === 'restart' ? 'the browser or tabctl was closed or restarted' : 'a system command blocked tabctl for 2 minutes and it had to restart'}. It had started ${new Span(fact.startedAgoMs)} ago. ${progress(fact.notes, fact.files)} It does not run again by itself.`,
      ];
    case 'frozen':
      return [
        line`Your script was ended, because it kept tabctl busy for ${new Span(fact.forMs)} without a pause, such as in an endless loop${fact.at ? line`. It was at ${scriptLine(fact.at)}` : ''}. Do heavy computing in your own shell.`,
      ];
    case 'failed':
      return [
        line`Your script failed${failedAt(fact.at)}`,
        ...(typeof fact.error === 'string' ? recovery(fact.error) : []),
        ...(fact.error === undefined
          ? []
          : [typeof fact.error === 'string' ? new Shown(fact.error) : line`The error: ${unsaid(fact.error)}`]),
      ];
    case 'returned nothing':
      return [line`Your script ended without an error and returned nothing.`];
    case 'secret cut':
      return [
        line`These are the first ${fact.shown} of ${fact.has} characters. The page is marked secret, so the whole is in no file. For the rest, return the text from there on: .slice(${fact.shown}).`,
      ];
    case 'bytes cleaned':
      return [
        line`A password or a text marked secret was in the bytes that your script gave as ${new PageText(fact.name)}. It was taken out, so the file is not the original.`,
      ];
    case 'secret not kept':
      return [
        line`This script had a page marked secret, so what it returned and noted was never on disk, and was lost when the program ended.`,
      ];
    case 'list':
      return fact.jobs.length ? listOf(fact.jobs) : [line`There were no jobs in the last day.`];
    case 'aside failed': {
      const what =
        fact.event === undefined
          ? line`Something your script did not wait for`
          : line`What your script does on ${new PageText(fact.event, 60)}`;
      const error = typeof fact.error === 'string' ? new PageText(fact.error) : unsaid(fact.error);
      return [line`${what} failed${failedAt(fact.at, '.')} The error: ${error}`];
    }
    case 'left under way': {
      const at = fact.at ? line` at ${scriptLine(fact.at)}` : '';
      const ended = fact.how === 'finished' ? 'ended' : 'failed';
      return [
        line`Your script ${ended} while ${new Word(fact.call, 60)} was still under way${at}. ${BECAME[fact.became]} A script has to wait for what it starts, with \`await\`.`,
      ];
    }
    case 'shared by all tabs':
      return [line`${INSTEAD[fact.what]}`];
    case 'background':
      return [
        line`bringToFront() leaves the tab in the background. Use its page directly. For keyboard input, focus the field with locator.focus().`,
      ];
    case 'says online':
      return [
        line`Your tabs are offline: every request fails. But \`navigator.onLine\` still says true there and no \`offline\` event came, because the browser can change that only for other tabs too, also those of the person. If your page goes by it: await page.evaluate(() => { Object.defineProperty(navigator, 'onLine', { get: () => false, configurable: true }); dispatchEvent(new Event('offline')) })`,
      ];
  }
}

const unsaid = ({ kind, call }: Unsaid): Said =>
  line`${new Word(kind, 60)}${call === undefined ? '' : line` of ${new Word(call, 60)}`}. Its text is left out, because this script had a page marked secret. To read it, catch the error in the script and return what you need of it.`;

const scriptLine = ({ number, code, offset }: ScriptLine): Said =>
  code === undefined ? line`line ${number}` : line`line ${number}: ${new PageText(code, 160, offset)}`;

function failedAt(at: Failed, end: '' | '.' = ''): Said {
  if (at === undefined) return line`. The error does not say in which line.`;
  if (at === 'threw no Error') return line`. What it threw is no Error, so the line is not known.`;
  return line` at ${scriptLine(at)}${end}`;
}

const some = (count: number, what: 'note' | 'file'): Said =>
  count === 0 ? line`no ${what}` : count === 1 ? line`1 ${what}` : line`${count} ${what}s`;

function progress(notes: number, files: number): Said {
  if (!notes && !files) return line`It had noted nothing and finished no file, so how far it got is not known.`;
  return line`Before that it wrote ${some(notes, 'note')} and finished ${some(files, 'file')}, all given here.`;
}

const MOST_LISTED = 20;

function listOf(jobs: readonly Listed[]): readonly Said[] {
  const older = jobs.length - MOST_LISTED;
  const shown = jobs.slice(0, MOST_LISTED).map(({ job, state, startedAgoMs, tabs, lastNote }) => {
    const start = line`${job}: ${state}, ${state === 'never ran' ? 'sent' : 'started'} ${new Span(startedAgoMs)} ago`;
    const withTabs = tabs.length ? line`${start}, tabs ${list(tabs, 5)}` : start;
    return lastNote === undefined ? withTabs : line`${withTabs}, last note: ${new PageText(lastNote, 80)}`;
  });
  if (older <= 0) return shown;
  return [...shown, older === 1 ? line`1 older job is not listed.` : line`${older} older jobs are not listed.`];
}
