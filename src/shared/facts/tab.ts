// Which tab, and what became of it.
import { Address, line, listed, PageText, Span } from '../answer.ts';
import type { Draft, Name, Said } from '../answer.ts';
import { list, ran } from './common.ts';
import type { Known, Ran } from './common.ts';

export type TabFact = { readonly about: 'tab' } & (
  | {
      /** An agent came back to a tab that is gone. Its page is open again, but the script does not go on there. */
      readonly is: 'opened again';
      readonly ran: Ran;
      readonly was: Name;
      readonly now: Name;
      readonly why: Gone;
      readonly address: string;
      readonly page: Known<{ readonly address: string; readonly title: string }>;
    }
  | {
      readonly is: 'not opened again';
      readonly ran: Ran;
      readonly was: Name;
      readonly why: Gone;
      readonly address: string;
      readonly error: string;
    }
  /** On purpose, so it stays closed. */
  | {
      readonly is: 'closed';
      readonly ran: Ran;
      readonly tab: Name;
      /** `person` also stands for a page that closed itself: the browser does not say which. */
      readonly by: 'person' | 'script';
      readonly address: string;
    }
  /** The browser restarted, and this is another tab now. Told once. `address`: of the one before. */
  | { readonly is: 'number again'; readonly ran: Ran; readonly tab: Name; readonly address: string }
  | { readonly is: 'missing'; readonly ran: Ran; readonly tab: Name }
  | { readonly is: 'not connected'; readonly ran: Ran; readonly tab: Name; readonly error: string }
  | { readonly is: 'silent'; readonly ran: Ran; readonly tab: Name }
  | { readonly is: 'not made'; readonly ran: Ran; readonly error: string }
  /** A page opened it, and it stood still before tabctl reached it. `left`: it is the person's, as that page is. */
  | {
      readonly is: 'window stood still';
      readonly address: string;
      readonly became: 'left' | 'closed' | 'opening' | { readonly notOpenedAgain: string };
    }
  | { readonly is: 'busy'; readonly ran: Ran; readonly tab: Name; readonly job: Name; readonly forMs: number }
  | { readonly is: 'left open'; readonly tabs: readonly Left[] }
  /** `listened`: a script was still recording something there, and that has ended. */
  | {
      /** The program was. */
      readonly is: 'started again since';
      readonly tab: Name;
      readonly why: 'update' | 'crash';
      readonly listened: boolean;
      /** Passwords were typed there or texts marked, and nobody knows them any more. */
      readonly forgot: boolean;
      /** By name. `except`: what cannot move to another program. `lost`: the memory of the one before never arrived. */
      readonly store: 'kept' | 'empty' | { readonly except: readonly string[] } | { readonly lost: readonly string[] };
    }
  | { readonly is: 'secret'; readonly tab: Name }
  /** Its page did not answer at the end of the script. */
  | { readonly is: 'passwords unknown'; readonly tab: Name }
  /** Its page is marked secret. */
  | { readonly is: 'print not kept'; readonly tab: Name }
);
/** Without a title when its page is marked secret. */
export interface Left {
  readonly tab: Name;
  readonly title: string | undefined;
}
export type Gone = { readonly unusedMs: number } | 'restart';

export function sayTab(fact: TabFact): readonly Draft[] {
  switch (fact.is) {
    case 'opened again':
      return [
        line`${ran(fact.ran)}${fact.was} ${gone(fact.why)}, so its page has been opened again in ${fact.now}.`,
        line`Address when it closed: ${new Address(fact.address)}`,
        ...arrived(fact.address, fact.page),
        line`Anything typed there and not saved is lost. Check the page, then continue in ${fact.now}.`,
      ];
    case 'not opened again':
      return [
        line`${ran(fact.ran)}${fact.was} ${gone(fact.why)}. Opening its page again failed: ${new PageText(fact.error)}`,
        line`Address when it closed: ${new Address(fact.address)}`,
      ];
    case 'closed':
      return [
        line`${ran(fact.ran)}${fact.tab} was closed by ${fact.by === 'person' ? 'the person using the browser or by the page itself' : 'a script'}, so it was not opened again.`,
        line`Address when it closed: ${new Address(fact.address)}`,
      ];
    case 'number again':
      return [
        line`${ran(fact.ran)}The browser restarted and gave the number of ${fact.tab} to a tab that it opened since. From now on ${fact.tab} means that one.`,
        line`Address of the one before: ${new Address(fact.address)}`,
        line`Anything typed there and not saved is lost. Look at ${fact.tab} before you continue.`,
      ];
    case 'missing':
      return [line`${ran(fact.ran)}There is no tab ${fact.tab}. tabs() lists the ones that are open.`];
    case 'not connected':
      return [
        line`${ran(fact.ran)}${fact.tab} is open, but tabctl could not connect to it: ${new PageText(fact.error)}. Browsers allow no access to their own pages, such as settings and the extension store.`,
      ];
    case 'silent':
      return [
        line`${ran(fact.ran)}${fact.tab} is open, but its page did not answer, so tabctl could not connect to it. It may be busy: try again in a moment. Or it asked something before, and only the person can answer that.`,
      ];
    case 'not made':
      return [line`${ran(fact.ran)}The browser did not open a new tab: ${new PageText(fact.error)}.`];
    case 'window stood still':
      return [
        line`A window that a page opened stood still before tabctl was ready for it, mostly because it asked something at once. ${stoodStill(fact.became)} Its address: ${new Address(fact.address)}`,
      ];
    case 'busy':
      return [
        line`${ran(fact.ran)}${fact.tab} is in use: ${fact.job} has had it for ${new Span(fact.forMs)}. Use another tab, wait for that job, or end it with \`stop\`.`,
      ];
    case 'left open':
      // Every name: whoever does not know of a tab cannot close it.
      return fact.tabs.length ? [line`${listed(fact.tabs.map(open), fact.tabs.length)}`] : [];
    case 'started again since':
      return [
        line`tabctl ${fact.why === 'update' ? 'was updated' : 'ended unexpectedly and started again'} since ${fact.tab} was last used. ${fact.listened ? 'What a script was listening to there has ended. ' : ''}${kept(fact.store)}`,
        ...(fact.forgot
          ? [
              line`tabctl no longer knows what was marked with \`secret\` or typed as a password before that. Mark again what must stay hidden.`,
            ]
          : []),
      ];
    case 'secret':
      return [
        line`${fact.tab} is marked secret, so nothing its page shows, asks or says in errors is given here, and of this answer only what the script gave with give() is in a file.`,
      ];
    case 'passwords unknown':
      return [
        line`The page in ${fact.tab} did not answer at the end. A password that it has put into a field by itself is not known then, and not hidden here.`,
      ];
    case 'print not kept':
      return [
        line`The page in ${fact.tab} printed. It is marked secret, so no PDF was made. Nothing came out of a printer.`,
      ];
  }
}

function stoodStill(became: Extract<TabFact, { is: 'window stood still' }>['became']): Said {
  if (became === 'left') return line`It is one of the person's, so it was left as it is.`;
  if (became === 'closed') return line`It was closed.`;
  if (became === 'opening') return line`It was closed. Tabctl tried to open it again and has no answer yet.`;
  return line`It was closed, and opening it again failed: ${new PageText(became.notOpenedAgain)}.`;
}

const gone = (why: Gone): Said =>
  why === 'restart'
    ? line`was lost when the browser restarted`
    : line`had been closed after ${new Span(why.unusedMs)} without use`;

function arrived(was: string, page: Extract<TabFact, { is: 'opened again' }>['page']): readonly Said[] {
  if (page === 'pending') return [line`It is still loading, so its title and where it leads are not known yet.`];
  if (page === 'unknown') return [line`Its title and where it leads now are not known.`];
  const { address, title } = page.known;
  return [
    ...(address === was ? [] : [line`It now redirects to: ${new Address(address)}`]),
    line`Title now: ${new PageText(title)}`,
  ];
}

const TITLES = 20;
function open({ tab, title }: Left, at: number): Said {
  if (at >= TITLES) return line`[${tab}]`;
  return title === undefined ? line`[${tab} "(marked secret)"]` : line`[${tab} ${new PageText(title, 60)}]`;
}

function kept(store: Extract<TabFact, { is: 'started again since' }>['store']): Said {
  const names = (all: readonly string[]) =>
    list(
      all.map((name) => new PageText(name, 60)),
      10,
    );
  if (store === 'kept') return line`\`store\` was kept.`;
  if (store === 'empty') return line`There was nothing in \`store\`.`;
  if ('lost' in store) return line`What was in \`store\` is lost: ${names(store.lost)}.`;
  return line`\`store\` was kept, except ${names(store.except)}: a password, a secret, or not plain data.`;
}
