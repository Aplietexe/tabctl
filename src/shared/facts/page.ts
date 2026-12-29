// What a page shows, asks and sends.
import { Address, line, PageText, Shown } from '../answer.ts';
import type { Draft, Name, Said } from '../answer.ts';
import { list, sent, where } from './common.ts';
import type { Open, Sent, Where } from './common.ts';

export type PageFact = { readonly about: 'page' } &
  /** The agent has not seen this page yet, so it gets the start of it. */
  (
    | (Open & {
        readonly is: 'new';
        readonly tab: Name;
        readonly address: string;
        readonly title: string;
        readonly view: string;
      })
    /** Others that it has not seen either. */
    | { readonly is: 'not shown'; readonly tabs: readonly Name[] }
    /** `Open`: more can change. */
    | (Open & {
        readonly is: 'compared';
        readonly tab: Name;
        /** With what an agent saw last, or if none ever did, with the page before the script's first action. */
        readonly since: 'seen' | 'first action';
        /** Where it is now, if that is another place than then. */
        readonly wentTo: string | undefined;
        readonly change: Change;
      })
    /** Of a page where only code of the script ran. What changed there is not told. */
    | (Open & { readonly is: 'still open'; readonly tab: Name })
    /** Read before it was finished. Said also if the tab is closed by now. */
    | (Open & { readonly is: 'read while loading'; readonly tab?: Name; readonly address: string })
    | (Where & {
        readonly is: 'refused by server';
        readonly request: Sent;
        readonly status: number;
        readonly says: string;
      })
    | (Where & {
        readonly is: 'request failed';
        readonly request: Sent;
        /** Only an error before there was a connection means that the server got nothing. */
        readonly arrived: 'no' | 'maybe';
        readonly error: string;
      })
    /** The script closed the tab before the server answered. */
    | { readonly is: 'closed too early'; readonly tab: Name; readonly requests: readonly Sent[] }
    /** The browser's own bubble, such as "Please fill out this field". */
    | (Where & { readonly is: 'field refused'; readonly field: string; readonly says: string })
    | (Where & { readonly is: 'question'; readonly question: Question })
  );

export type Change =
  | { readonly is: 'something'; readonly lines: string }
  | { readonly is: 'nothing' }
  /** There is nothing to compare with, so this is where the tab is and what it shows now. */
  | {
      readonly is: 'not compared';
      /** `left`: another page was loaded after what the script did. The others are about the page before that. */
      readonly why: 'left' | Unread;
      readonly address: string;
      readonly view: string;
    }
  | { readonly is: 'unknown'; readonly why: Unread | 'closed' };
export type Unread = 'too slow' | 'not readable';

export type Question =
  | { readonly kind: 'alert'; readonly says: string }
  | { readonly kind: 'confirm'; readonly says: string; readonly answer: 'ok' | 'cancel' | 'closed by the browser' }
  | {
      readonly kind: 'prompt';
      readonly says: string;
      readonly answer: { readonly typed: string } | 'cancel' | 'closed by the browser';
    }
  | { readonly kind: 'leave'; readonly answer: 'left' | 'stayed' }
  /** The browser closed it before tabctl could read it. Sometimes even the kind is unknown. */
  | { readonly kind: 'alert' | 'confirm' | 'prompt' | 'unknown'; readonly says?: never };

export function sayPage(fact: PageFact, count = 1): readonly Draft[] {
  const times = count > 1 ? line` ×${count}` : '';
  switch (fact.is) {
    case 'new':
      return [
        line`${fact.tab} is at ${new Address(fact.address, 'brief')} ${new PageText(fact.title)}:`,
        new Shown(fact.view),
        ...more(fact.tab, fact),
      ];
    case 'not shown':
      return [
        fact.tabs.length === 1
          ? line`One more page is open that you have not seen: ${list(fact.tabs, 1)}. To see it, pass its name as \`tab\` and return look(page).`
          : line`${fact.tabs.length} more pages are open that you have not seen: ${list(fact.tabs, fact.tabs.length)}. To see one, pass its name as \`tab\` and return look(page).`,
      ];
    case 'compared':
      return compared(fact);
    case 'still open':
      return more(fact.tab, fact);
    case 'read while loading': {
      const tab = fact.tab ? line` in ${fact.tab}` : '';
      const waiting = fact.waiting.length ? line` Pending ${requests(fact.waiting)}.` : '';
      const coming = fact.coming.length ? line` Still coming from ${requests(fact.coming)}.` : '';
      return [line`Read of ${new Address(fact.address, 'brief')}${tab} may be incomplete.${waiting}${coming}`];
    }
    case 'refused by server': {
      const refused = line`The server refused ${sent(fact.request)}: ${fact.status}`;
      return [
        fact.says.trim()
          ? line`${refused} ${new PageText(fact.says)} ${where(fact)}${times}`
          : line`${refused} ${where(fact)}${times}`,
      ];
    }
    case 'request failed':
      return [
        fact.arrived === 'no'
          ? line`${sent(fact.request)} did not reach the server: ${new PageText(fact.error)} ${where(fact)}${times}`
          : line`The connection broke before the server answered ${sent(fact.request)}: ${new PageText(fact.error)}. It may have gone through, so check before sending it again ${where(fact)}${times}`,
      ];
    case 'closed too early':
      return [
        line`Your script closed ${fact.tab} before the server answered ${requests(fact.requests)}. Whether it went through is not known.`,
      ];
    case 'field refused':
      return [
        line`The browser does not accept the field ${new PageText(fact.field, 60)}: ${new PageText(fact.says)} ${where(fact)}`,
      ];
    case 'question':
      return [line`${asked(fact.question)} ${where(fact)}`];
  }
}

function requests(all: readonly Sent[]): Said {
  const groups = Map.groupBy(all, ({ method, url }) => JSON.stringify([method, url]));
  const shown: Said[] = [];
  let left = all.length;
  for (const group of groups.values()) {
    const [first] = group;
    if (!first || shown.length === 4) break;
    shown.push(group.length === 1 ? sent(first) : line`${sent(first)} ×${group.length}`);
    left -= group.length;
  }
  const names = list(shown, 4);
  return left ? line`${names} and ${left} more` : names;
}

function compared(fact: Extract<PageFact, { is: 'compared' }>): readonly Draft[] {
  const { tab, since, wentTo, change } = fact;
  const still = more(tab, fact);
  switch (change.is) {
    case 'something': {
      const at = wentTo === undefined ? line`${tab}` : line`${tab}, now at ${new Address(wentTo, 'brief')},`;
      const then = since === 'seen' ? 'you last saw it' : 'before your script acted there';
      return [line`Changed in ${at} since ${then}:`, new Shown(change.lines), ...still];
    }
    case 'nothing': {
      const went = wentTo === undefined ? undefined : line`${tab} went to ${new Address(wentTo, 'brief')}.`;
      // With an answer still to come, "no change" would be read as the result.
      if (still.length) return went ? [went, ...still] : still;
      // Not that nothing changed: a page can show more than look() sees, and do more than it shows.
      return [
        went
          ? line`${went} look(page) shows no other change in the text.`
          : line`look(page) shows no change in the text of ${tab}.`,
      ];
    }
    case 'not compared': {
      const at = new Address(change.address, 'brief');
      return [
        change.why === 'left'
          ? line`After what your script did in ${tab}, a page was loaded there. What had changed until then is not known. It is now at ${at}:`
          : line`What changed in ${tab} is not known, because before your script acted there its page ${unread(change.why)}. It is now at ${at}:`,
        new Shown(change.view),
        ...still,
      ];
    }
    case 'unknown':
      return [
        change.why === 'closed'
          ? line`What changed in ${tab} is not known, because it closed.`
          : line`What changed in ${tab} is not known, because its page ${unread(change.why)}. look(page) tries again.`,
        ...still,
      ];
  }
}

const unread = (why: Unread) => (why === 'too slow' ? 'took too long to read' : 'could not be read');

function more(tab: Name, { waiting, coming }: Open): readonly Said[] {
  const none = waiting.length ? line`No reply yet to ${requests(waiting)}` : undefined;
  const part = coming.length ? line`${none ? 'the' : 'The'} answer to ${requests(coming)} is still coming` : undefined;
  const said = none && part ? line`${none}, and ${part}` : (none ?? part);
  return said ? [line`${said} (in ${tab}).`] : [];
}

function retry(kind: 'confirm' | 'prompt'): Said {
  return line`Check the result before retrying. To accept only an authorized question, set expected to its exact text and use page.once('dialog', d => d.type() === '${kind}' && d.message() === expected ? d.accept() : d.dismiss()) before the action.`;
}

function asked(question: Question): Said {
  if (question.kind === 'leave')
    return question.answer === 'left'
      ? line`The page asked whether to leave, because what is typed there is not saved. The answer was yes, so it is lost.`
      : line`The page was not left, because what is typed there is not saved. To leave anyway and lose it: page.once('dialog', d => d.type() === 'beforeunload' ? d.accept() : d.dismiss()) before that.`;
  if (question.says === undefined) {
    if (question.kind === 'alert') return line`The browser suppressed an alert before tabctl could read it.`;
    const what =
      question.kind === 'unknown'
        ? line`The page asked something as it opened, before tabctl could see what.`
        : line`The browser suppressed a ${question.kind} dialog before tabctl could read it.`;
    return line`${what} The answer was Cancel, and the page goes on.`;
  }
  const says = line`The page asked: ${new PageText(question.says)}`;
  if (question.kind === 'alert') return line`The page showed a message: ${new PageText(question.says)}`;
  switch (question.answer) {
    case 'ok':
      return line`${says} The answer was OK.`;
    case 'cancel':
      return line`${says} The answer was Cancel. ${retry(question.kind)}`;
    case 'closed by the browser':
      return line`${says} The browser closed the question by itself, which counts as Cancel. ${retry(question.kind)}`;
    default:
      return line`${says} The answer was ${new PageText(question.answer.typed)}.`;
  }
}
