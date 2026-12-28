// Could this log of the real channel have come from the browser as the imitation has it? If not, the imitation is wrong
// about browsers, and then the core's tests prove less than they seem to.
//
// The log shows when messages were delivered, not when they were made. Events are in the order they were made in, and so
// are replies, but a reply may have been made before an event that was delivered earlier. So for each reply `fits` looks
// for a moment between the events at which the browser could have given it, not earlier than the reply before it, and as
// early as possible, which leaves the most room for the next ones.
import type { BrowserEvent, JsonObject, Op, ToExtension, ToProgram } from '../../src/shared/channel.ts';
import type { TabId } from '../../src/shared/names.ts';
import { textOf, type Logged } from './imitation.ts';

/** `unknown`: nobody was connected, so a question may be open that the log does not show. */
interface TabThen {
  readonly question: 'open' | 'none' | 'unknown';
  readonly removed: boolean;
}
interface Request {
  readonly op: Op;
  readonly give: JsonObject;
  /** How many events had been delivered when it was sent. */
  readonly after: number;
}

/**
 * What the browser answers itself, also while a question has stopped the page: measured in Chrome and Vivaldi. Connecting
 * a tab that the extension holds already is one of these too. In Chrome a new address also closes the question.
 */
const WITHOUT_THE_PAGE =
  /^(Page\.(screencastFrameAck|startScreencast|stopScreencast|getNavigationHistory|navigate)|(Network|Storage)\.\w+Cookies|Input\.dispatch(Mouse|Key)Event|Target\.getTargetInfo)$/;

/** `before`: tabs that an earlier program had connected. The last words of one can come after the greeting of the next. */
export function fits(log: readonly Logged[], before: ReadonlySet<TabId> = new Set()): string[] {
  const check = new Check(before, log);
  for (const { to, message } of log) {
    if (to === 'extension') check.sent(message as ToExtension);
    else check.arrived(message as ToProgram);
  }
  return check.verdict();
}

class Check {
  private readonly before: ReadonlySet<TabId>;
  private readonly wrong: string[] = [];
  private readonly requests = new Map<number, Request>();
  private readonly results: { readonly request: Request; readonly id: number; readonly result: unknown }[] = [];
  private readonly answered = new Set<number>();
  private readonly parts = new Map<number, string[]>();
  /** What the events say about each tab: how it was after how many of them. */
  private readonly history = new Map<TabId, { readonly after: number; readonly was: TabThen }[]>();
  private readonly connected = new Set<TabId>();
  private readonly failed = new Set<number>();
  private readonly away = new Set<TabId>();
  private readonly gaps = new Map<TabId, number>();
  /** Events of tabs that we did not connect. The extension may have, and then it says so later. */
  private readonly heardFirst = new Map<TabId, number>();
  private count = 0;
  private last: number | undefined;

  constructor(before: ReadonlySet<TabId>, log: readonly Logged[]) {
    this.before = before;
    for (const { message } of log) if ('reply' in message && 'error' in message) this.failed.add(message.reply);
  }

  sent(message: ToExtension): void {
    if ('part' in message) {
      const parts = this.parts.get(message.long) ?? [];
      parts[message.part] = message.text;
      this.parts.set(message.long, parts);
      if (Object.keys(parts).length === message.of) this.sent(JSON.parse(parts.join('')) as ToExtension);
    }
    if (!('op' in message)) return;
    const { id, op, give } = message;
    if (this.requests.has(id)) this.wrong.push(`request ${id}: this number was used before`);
    this.requests.set(id, { op, give, after: this.count });
    const tab = give['tab'] as TabId;
    if (op === 'attach') this.connected.add(tab);
    if (this.failed.has(id)) return;
    if (op === 'detach' && (this.connected.has(tab) || this.before.has(tab))) this.away.add(tab);
    if (op === 'attach' && this.away.delete(tab)) this.gaps.set(tab, (this.gaps.get(tab) ?? 0) + 1);
  }

  arrived(message: ToProgram): void {
    if ('event' in message) return this.event(message.event, message.is);
    if (!('reply' in message)) return;
    const { reply: id } = message;
    const request = this.requests.get(id);
    if (!request) this.wrong.push(`reply ${id}: nothing was asked under this number`);
    else if (this.answered.has(id)) this.wrong.push(`reply ${id}: this is the second one`);
    else if ('result' in message) this.results.push({ request, id, result: message.result });
    this.answered.add(id);
  }

  private event(number: number, is: BrowserEvent): void {
    if (this.last !== undefined && number !== this.last + 1)
      this.wrong.push(`event ${number}: it came after ${this.last}`);
    this.last = number;
    this.count++;
    if (!('tab' in is)) return;
    const { tab } = is;
    const now = this.after(tab, this.count);
    const say = (what: string) => this.wrong.push(`event ${number}, ${is.on}, tab ${tab}: ${what}`);
    if (now.removed && !isAfterwards(is)) say('the tab was closed before');
    if (is.on === 'popup') {
      this.connected.add(tab);
      this.heardFirst.delete(tab);
    }
    if (is.on === 'removed') this.became(tab, { question: 'none', removed: true });
    if (is.on === 'detached' && !now.removed) this.became(tab, { ...now, question: 'unknown' });
    if (is.on === 'cdp') {
      this.dialog(tab, is.method, now, say);
      if (!this.connected.has(tab)) this.heardFirst.set(tab, number);
    }
  }

  /** A person can answer while we are away. Even the opening may arrive only after we connect again. */
  private missed(tab: TabId): boolean {
    const left = this.gaps.get(tab) ?? 0;
    if (!left) return false;
    this.gaps.set(tab, left - 1);
    return true;
  }

  private dialog(tab: TabId, method: string, now: TabThen, say: (what: string) => void): void {
    if (method === 'Page.javascriptDialogOpening') {
      if (now.question === 'open' && !this.missed(tab)) say('it asks something while another question of it is open');
      this.became(tab, { ...now, question: 'open' });
    }
    if (method === 'Page.javascriptDialogClosed') {
      if (now.question === 'none' && !this.missed(tab)) say('a question was closed, and none was open');
      this.became(tab, { ...now, question: 'none' });
    }
  }

  private after(tab: TabId, events: number): TabThen {
    const past = this.history.get(tab)?.findLast(({ after }) => after <= events);
    return past?.was ?? { question: 'unknown', removed: false };
  }
  private became(tab: TabId, was: TabThen): void {
    this.history.set(tab, [...(this.history.get(tab) ?? []), { after: this.count, was }]);
  }

  verdict(): string[] {
    for (const [tab, number] of this.heardFirst)
      if (!this.before.has(tab)) this.wrong.push(`event ${number}, cdp, tab ${tab}: nobody had connected it`);
    const made = new Set<TabId>();
    let earliest = 0;
    for (const { request, id, result } of this.results) {
      const from = Math.max(earliest, request.after);
      const why = this.refusedAt(request, result, made);
      let at = from;
      while (at <= this.count && why(at)) at++;
      if (at <= this.count) earliest = at;
      else this.wrong.push(`reply ${id}, ${what(request)}: it succeeded, but ${why(from) ?? 'it could not'}`);
    }
    return this.wrong;
  }

  /** Why the browser could not have given this result at a moment. */
  private refusedAt(
    { op, give, after }: Request,
    result: unknown,
    made: Set<TabId>,
  ): (at: number) => string | undefined {
    const id = give['tab'] as TabId;
    const then = (at: number) => this.after(id, at);
    const closed = (at: number) => (then(at).removed ? 'the tab was closed' : undefined);
    const stopped = (at: number) => (then(at).question === 'open' ? 'a question had stopped the page' : undefined);
    if (op === 'create') {
      const { tab } = result as { tab: TabId };
      const old = made.has(tab) || this.after(tab, after).removed;
      made.add(tab);
      return () => (old ? `tab ${tab} is not new` : undefined);
    }
    if (op === 'close') return () => closed(after);
    if (op === 'detach' || op === 'attach') return closed;
    if (op !== 'cdp') return () => undefined;
    if (WITHOUT_THE_PAGE.test(textOf(give, 'method'))) return closed;
    if (give['method'] !== 'Page.handleJavaScriptDialog') return (at) => closed(at) ?? stopped(at);
    const heardThrough = give['heardThrough'];
    const offset = (this.last ?? 0) - this.count;
    const heard = typeof heardThrough === 'number' ? heardThrough - offset : 0;
    const knew = Number.isInteger(heard) && heard <= after ? then(heard).question : 'unknown';
    return (at) => {
      const question = knew === 'unknown' ? then(at).question : knew;
      return closed(at) ?? (question === 'none' ? 'no question was open' : undefined);
    };
  }
}

/**
 * What is still told of a tab that is closed. Chrome says that the tab is gone first and takes its page apart afterwards,
 * frame by frame, and what the closing broke off has failed, also a load that led to an app. But a page that is gone asks
 * nothing. A window is told of before it is gone (extension/debug.ts), and the core gets on without that too.
 */
const isAfterwards = (is: BrowserEvent): boolean =>
  ['popup', 'detached', 'refused', 'toApp', 'came'].includes(is.on) ||
  (is.on === 'cdp' && !/^(Page\.javascriptDialog|Log\.)/.test(is.method));

const what = ({ op, give }: Request) =>
  [op, textOf(give, 'method'), textOf(give, 'tab') && `tab ${textOf(give, 'tab')}`].filter(Boolean).join(' ');
