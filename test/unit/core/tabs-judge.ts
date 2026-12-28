// Watches what the core orders and says what is wrong with it. It knows the promises of SPEC.md, what the scripts did,
// and the browser's own record, but nothing of the core's state.
import type { AskId, Idle, Refusal, TabEvent, TabFact, TabOrder } from '../../../src/core/tabs.ts';
import type { JobId, TabId } from '../../../src/core/names.ts';
import { must } from './broken.ts';
import { record, type Record_ } from './tabs-record.ts';
import type { AskedInPage, Browser } from '../../harness/imitation.ts';

const SECOND = 1000;
const HOUR = 3600 * SECOND;

const length = (idle: Idle): number => (idle === 'never' ? Infinity : idle);
const reopensAt = ({ address, siteOnly }: Record_): string => (siteOnly ? siteOf(address) : address);

/** After these, nothing is heard of a question any more. */
const OUT_OF_SIGHT: ReadonlySet<TabEvent['on']> = new Set(['cut', 'let go', 'question closed']);

const isLate = ({ closing }: Record_, now: number) => closing !== undefined && now - closing >= 10 * SECOND;

interface Asked {
  readonly job: JobId;
  readonly tab: TabId | undefined;
  readonly at: number;
}

export class Judge {
  readonly tabs = new Map<TabId, Record_>();
  readonly jobs = new Set<JobId>();
  readonly has = new Map<TabId, { readonly job: JobId; readonly since: number }>();
  readonly asks = new Map<AskId, Asked>();
  private readonly known = new Map<
    AskedInPage,
    /** `excused`: heard so long before the tab was announced that it may be forgotten. */
    {
      readonly at: number;
      answered: boolean;
      closed: boolean;
      readonly closing: boolean;
      replaced?: true;
      excused?: true;
      privateWhenClosed?: true;
      toldTo?: JobId;
      owedTo?: JobId;
    }
  >();
  /** Names whose page is being opened again, and the tab that was made for it. */
  private readonly reopening = new Map<TabId, TabId | undefined>();
  private readonly reopened = new Set<TabId>();
  /** Its script is over, and what the core still has to say to it comes now. */
  private ending: { readonly job: JobId; readonly had: ReadonlySet<TabId> } | undefined;
  readonly granted: { readonly job: JobId; readonly tab: TabId }[] = [];
  private readonly browser: Browser;
  constructor(browser: Browser) {
    this.browser = browser;
  }

  tab(id: TabId): Record_ {
    const known = this.tabs.get(id);
    if (known) return known;
    const page = this.browser.ever.get(id);
    const one = record(page?.ours ?? false, page?.url ?? '');
    this.tabs.set(id, one);
    return one;
  }

  holder = (id: TabId): JobId | undefined => {
    const job = this.has.get(id)?.job;
    return job !== undefined && this.jobs.has(job) ? job : undefined;
  };
  /** Has a script anything to do with it right now? */
  private used = (id: TabId, now: number): boolean =>
    this.holder(id) !== undefined ||
    this.ending?.had.has(id) ||
    (this.tab(id).scriptCloses && !isLate(this.tab(id), now)) ||
    [...this.asks.values()].some(({ tab }) => tab === id);

  // ---- what happened

  heard(event: TabEvent, now: number): void {
    if (event.on === 'began') this.jobs.add(event.job);
    if (event.on === 'over') {
      this.jobs.delete(event.job);
      const had = [...this.has].filter(([, { job }]) => job === event.job).map(([id]) => id);
      this.ending = { job: event.job, had: new Set(had) };
      for (const id of had) this.free(id, now);
    }
    if (event.on === 'wanted') this.asks.set(event.ask, { job: event.job, tab: event.tab, at: now });
    if (event.on === 'wanted') {
      this.tab(event.tab).used ||= now;
      this.forgets(event.tab, now);
    }
    if (event.on === 'browser ended')
      for (const tab of this.tabs.values())
        // Nobody closed it: the browser was about to quit.
        if (tab.sawIt && now - tab.wentAt < 30 * SECOND) {
          if (tab.why === 'person' && tab.wasMine) tab.why = undefined;
          if (tab.orWhy === 'person') tab.orWhy = 'restart';
        }
    if (event.on === 'wanted new') this.asks.set(event.ask, { job: event.job, tab: undefined, at: now });
    if (!('tab' in event)) return;
    const { tab: id } = event;
    const tab = this.tab(id);
    if (event.on === 'asked' && tab.window) tab.window.heard = true;
    if (event.on === 'connected' && event.attempt === tab.attempt) tab.window = undefined;
    if ((event.on === 'connected' || event.on === 'not connected') && event.attempt === tab.attempt) tab.answered = now;
    if (event.on === 'not connected' && event.attempt === tab.attempt) tab.givenUp = true;
    if (event.on === 'cut' || event.on === 'let go') tab.wasCut = now;
    if (event.on === 'connected' && event.attempt === tab.attempt) tab.connected = !tab.givenUp;
    if (event.on === 'cut' || event.on === 'removed') tab.connected = false;
    if (event.on === 'script closes') {
      // One that is closed already stays as it was. But if that came long before its announcement, it is forgotten.
      tab.scriptCloses = tab.why === undefined || !tab.wasMine;
      if (isLate(tab, now)) tab.closing = undefined;
    }
    if (event.on === 'not closed') {
      tab.closing = undefined;
      tab.scriptCloses = false;
    }
    if (event.on === 'kept') tab.keep = [length(event.idle), length(event.idle)];
    if (event.on === 'listened') tab.listened = event.listened;
    if (event.on === 'marked secret') tab.secret = true;
    if (event.on === 'appeared' && event.agents) {
      if (!tab.mine) tab.used ||= now;
      tab.appeared ||= now;
      const lost = ({ mine, why, orWhy, address, wentAt, back }: Record_) =>
        mine &&
        (why === 'restart' || orWhy === 'restart') &&
        address === event.address &&
        now - wentAt < 120 * SECOND &&
        back === undefined;
      // An empty one is worth nothing to anybody either.
      tab.isCopy ||= !tab.mine && event.address === 'about:blank';
      const from = [...this.tabs.values()].filter(lost);
      if (from[0] && !tab.mine) {
        from[0].back = id;

        tab.mine = true;
        const opened = [...this.reopened, ...this.reopening.keys()].map((old) => reopensAt(this.tab(old)));
        tab.isCopy ||= opened.includes(event.address);
        from[0].taken = from.length === 1 && !tab.isCopy && !this.reopened.has(id);
        if (event.address !== 'about:blank') {
          tab.secret ||= from.every((one) => one.secret);
          tab.siteOnly ||= from.every((one) => one.siteOnly);
          tab.keep = [
            Math.min(2 * HOUR, ...from.map(({ keep }) => keep[0])),
            Math.max(...from.map(({ keep }) => keep[1])),
          ];
        }
      }
    }
    const isLeaving = tab.closing !== undefined && !isLate(tab, now);
    const isNews = event.on === 'went' || (event.on === 'connected' && !tab.givenUp && event.attempt === tab.attempt);
    if (isNews) tab.news = true;
    if (isNews && !isLeaving && !tab.fresh && !tab.why) {
      tab.address = event.address;
      tab.siteOnly = false;
    }
    if (this.has.has(id)) tab.itsAddress = tab.address;
    if (event.on === 'created') {
      if (isLeaving) {
        if (event.for.is === 'lost') this.reopening.delete(event.for.tab);
        return;
      }
      tab.isCopy = false;
      tab.fresh = tab.mine = true;
      tab.keep = [2 * HOUR, 2 * HOUR];
      tab.used = now;
      if (event.for.is === 'window') [tab.windowOf, tab.address] = [event.for.job, event.for.address];
      if (event.for.is === 'lost') {
        const old = this.tab(event.for.tab);
        // Closed before the page got there: it was never more than an empty tab.
        if (tab.why) this.reopening.delete(event.for.tab);
        else {
          [tab.keep, tab.secret, tab.address] = [old.keep, old.secret, reopensAt(old)];
          this.reopening.set(event.for.tab, id);
        }
      }
    }
    if (event.on === 'arrived') {
      for (const old of this.opensAgain(id)) this.reopened.add(old);
      tab.fresh = false;
      tab.used = now;
      // Unless it was closed meanwhile.
      if (tab.windowOf !== undefined && this.jobs.has(tab.windowOf) && !tab.why) this.gets(id, tab.windowOf, now);
    }

    const isGone = event.on === 'not connected' && !event.exists;
    if (event.on === 'removed' || (isGone && (tab.mine || this.has.has(id)))) {
      this.opensAgain(id);
      if (tab.why === undefined && isLate(tab, now)) tab.orWhy = 'person';
      if (tab.why === undefined) [tab.wentAt, tab.wasMine, tab.sawIt] = [now, tab.mine, true];
      tab.why ??= tab.scriptCloses ? 'script' : tab.closing === undefined ? 'person' : 'idle';
    }
    if (event.on === 'popup') {
      tab.itsAddress ??= event.address;
      if (!tab.news) tab.address = event.address;
      const from = this.tab(event.opener);
      const isKnown = from.mine || from.used > 0 || [...this.asks.values()].some((one) => one.tab === event.opener);
      if (!isKnown) tab.waitsFor = event.opener;
      this.announced(id, event.opener, now);
      if (from.secret) this.isSecretToo(id);
    }
    if (event.on === 'asked') this.asked(id, event.says, now);
    if (event.on === 'suppressed') this.asked(id, event.says, now, true);
    // Nobody else has to do with what the person answers in their own tab.
    if (OUT_OF_SIGHT.has(event.on) && !tab.mine && !this.used(id, now))
      for (const one of this.openOnes(id).map(this.about)) if (!one.answered) one.replaced = one.excused = true;
    if (event.on === 'question closed') {
      const [question] = this.openOnes(id);
      if (question) this.about(question).closed = true;
      if (question?.kind === 'beforeunload' && !event.yes && this.about(question).closing) {
        tab.closing = undefined;
        tab.scriptCloses = false;
      }
    }
  }

  /**
   * Whoever asks for a tab that is gone is told where it was. Of a secret one only the site, and one that a restart brought
   * back can be the copy of a secret one.
   */
  private saysWhere(id: TabId, said: string): void {
    const { address, itsAddress = address, secret } = this.tab(id);
    const itWas = [address, itsAddress].some((one) => said === siteOf(one) || (!secret && said === one));
    must(itWas, 'told a wrong address', this.tab(id));
  }

  private isSecretToo(id: TabId): void {
    const tab = this.tab(id);
    tab.secret = tab.siteOnly = true;
    for (const [other, { waitsFor }] of this.tabs) if (waitsFor === id) this.isSecretToo(other);
  }

  /** The names whose page was being opened in this tab: that is over now. */
  private opensAgain(id: TabId): TabId[] {
    const names = [...this.reopening].filter(([, now]) => now === id).map(([old]) => old);
    for (const old of names) this.reopening.delete(old);
    return names;
  }

  private announced(id: TabId, opener: TabId, now: number): void {
    const job = this.holder(opener);

    const recent = this.openOnes(id).some((question) => now - this.about(question).at < 60 * SECOND);
    if (!this.has.has(id) && !this.tab(id).connected) this.tab(id).window ??= { since: now, heard: recent };
    this.forgets(id, now);
    this.tab(id).mine ||= this.tab(opener).mine;
    if (job !== undefined || this.tab(id).mine) this.tab(id).used = now;
    if (job === undefined || this.has.has(id)) return;
    this.gets(id, job, now, this.tab(id).why !== undefined && this.tab(opener).secret);
  }
  /** What is heard of a tab before anybody knows whose it is. Also what it asked when we had been letting go for 10 s. */
  private forgets(id: TabId, now: number): void {
    const { mine, letGo = Infinity } = this.tab(id);
    for (const [question, one] of this.known)
      if (question.tab === id && !mine && now - Math.min(one.at + 50 * SECOND, letGo) >= 10 * SECOND)
        one.excused = true;
  }
  private gets(id: TabId, job: JobId, now: number, privateWhenClosed = false): void {
    this.tab(id).itsAddress = this.tab(id).address;
    this.has.set(id, { job, since: now });
    for (const [question, one] of this.known) {
      if (question.tab !== id || one.owedTo !== undefined || one.toldTo !== undefined) continue;
      one.owedTo = job;
      if (privateWhenClosed) one.privateWhenClosed = true;
    }
  }

  private asked(id: TabId, says: string, now: number, closed = false): void {
    const question = this.browser.asked.find((one) => one.says === says);
    must(question?.tab === id, 'the test itself is wrong about a question');
    // The end of the one before was not heard, because nobody was connected.
    if (!closed) for (const open of this.openOnes(id)) this.about(open).replaced = true;
    const job = this.holder(id);
    const closing = this.tab(id).closing !== undefined;
    this.known.set(question, {
      at: now,
      answered: false,
      closed,
      closing,
      ...(job === undefined ? {} : { owedTo: job }),
    });
  }
  private about = (question: AskedInPage) => {
    const one = this.known.get(question);
    must(one !== undefined, 'told of a question that nobody has heard of');
    return one;
  };
  private openOnes = (id: TabId): AskedInPage[] =>
    [...this.known]
      .filter(([{ tab }, { closed, replaced }]) => tab === id && !closed && !replaced)
      .map(([question]) => question);

  /** The program ended. `same`: the browser goes on. */
  ended(same: boolean, knowsBrowser: boolean, now: number): void {
    // If none of the tabs that it wrote down is left, it cannot always tell the two apart.
    const known =
      knowsBrowser ||
      [...this.tabs].some(([id, { mine, isCopy, secret }]) => (mine || isCopy || secret) && this.browser.tabs.has(id));
    for (const [id, tab] of this.tabs) {
      const byUs = tab.scriptCloses ? 'script' : tab.closing === undefined ? 'person' : 'idle';
      if (!this.browser.tabs.has(id) && tab.why === undefined) {
        tab.why = byUs !== 'person' || (same && known) ? byUs : 'restart';
        if (isLate(tab, now)) tab.orWhy = same && known ? 'person' : 'restart';
        [tab.wentAt, tab.wasMine] = [now, tab.mine];
      }
      // It was closed before it was announced, and a minute later nobody remembered that.
      if (tab.why === 'person' && !tab.wasMine) tab.orWhy = 'restart';
      // Of a person's tab only the secret mark survives an update. The next script has yet to see its address.
      if (!tab.mine && this.browser.tabs.has(id)) {
        tab.address = '';
        delete tab.itsAddress;
        delete tab.news;
      }
      tab.scriptCloses = tab.listened = tab.sawIt = tab.connected = false;
      tab.window = tab.connecting = tab.answered = tab.closing = undefined;
    }
    // Its page was not there yet. The next program finds the name lost, whatever the browser brought back beside it.
    for (const old of this.reopening.keys()) this.tab(old).back = undefined;
    for (const list of [this.jobs, this.has, this.asks, this.known, this.reopening]) list.clear();
  }

  // ---- what the core orders

  ordered(order: TabOrder, now: number): void {
    switch (order.do) {
      case 'connect':
        // Of the person's tabs it keeps no record, so there it has to find out.
        must(!this.tab(order.tab).mine || !this.isClosed(order.tab, now), 'a closed tab is connected again', order);
        return this.connects(this.tab(order.tab), order.attempt, now);
      case 'let go':
        [this.tab(order.tab).connected, this.tab(order.tab).letGo] = [false, now];
        if (this.givesUp(order.tab, now)) return;
        must(this.jobs.size === 0, 'let go while a script runs', order);
        must(!this.tab(order.tab).listened, 'let go of a tab that something listens to', order);
        return must(now - this.tab(order.tab).used >= 60 * SECOND, 'let go too early', order);
      case 'close':
        return this.closes(order.tab, now);
      case 'create':
        if (order.for.is !== 'lost') return;
        must(!this.reopening.has(order.for.tab), 'a page is opened twice', order);
        must(!this.tab(order.for.tab).taken, 'a page is opened although the browser brought it back', order);
        must(!this.reopened.has(order.for.tab), 'a page is opened again although it was', order);
        this.reopening.set(order.for.tab, undefined);
        return;
      case 'answer':
        return this.answers(order.tab, order.yes, now);
      case 'grant':
        return this.grants(order.ask, order.tab, now);
      case 'refuse':
        return this.refuses(order.ask, order.why, now);
      case 'tell':
        return this.tells(order.job, order.fact);
      case 'go':
      case 'save':
      case 'wake':
        return;
    }
  }

  /** Once more in the same moment, as after a cut, belongs to the same try. */
  private connects(tab: Record_, attempt: number, now: number): void {
    tab.attempt = attempt;
    tab.connected = false;
    tab.letGo = undefined;
    if (tab.answered !== undefined && tab.answered !== now) tab.connecting = undefined;
    tab.connecting ??= now;
    tab.answered = undefined;
    tab.givenUp = false;
  }

  /** What is heard of a tab before the program knows whose it is, it remembers for a minute. */
  private isClosed(id: TabId, now: number): boolean {
    const { why, wasMine, wentAt } = this.tab(id);
    return why !== undefined && (wasMine || now - wentAt < 60 * SECOND);
  }

  /** It did not answer. A window of the person that stood still is left to them. */
  private givesUp(id: TabId, now: number): boolean {
    const tab = this.tab(id);
    const { connecting = now, window, answered } = tab;
    if (window && !tab.mine) this.has.delete(id);
    if (tab.wasCut === now) return true;
    if ((answered !== undefined || now - connecting < 5 * SECOND) && !window) return false;
    tab.givenUp = true;
    tab.wasCut ??= now;
    return true;
  }

  private closes(id: TabId, now: number): void {
    const tab = this.tab(id);
    // What a script wanted has been given up by now, so this is for another reason.
    if (isLate(tab, now)) tab.scriptCloses = false;
    must(tab.ours || tab.scriptCloses, 'a tab of the person is closed', { id });
    if (!tab.scriptCloses) {
      must(this.holder(id) === undefined || tab.window !== undefined, 'a tab in use is closed', { id });

      const { window } = tab;
      const stuck = window && (tab.givenUp || now - window.since >= (window.heard ? 15 : 5) * SECOND);
      const copy = tab.isCopy && now - tab.appeared >= 10 * SECOND;
      must(tab.fresh || stuck || copy || now - tab.used >= tab.keep[0], 'a tab is closed too early', {
        id,
        now,
        ...tab,
      });
    }
    tab.closing = now;
    // Both at the same moment, or it was closed so long before it was announced that nobody remembers.
    if (tab.why === 'person') tab.orWhy = tab.window ? 'script' : 'idle';
    if (tab.fresh) this.opensAgain(id);
  }

  private answers(id: TabId, yes: boolean, now: number): void {
    const [question] = this.openOnes(id);
    must(question !== undefined, 'an answer without a question', { id });
    const one = this.about(question);
    must(!one.answered, 'a question is answered twice', question);
    one.answered = true;
    if (question.kind === 'beforeunload' && !yes) this.tab(id).orWhy = 'person';
    if (!this.tab(id).ours && this.browser.tabs.has(id)) {
      must(this.used(id, now), 'a question of the person is answered', question);
      must(question.kind !== 'beforeunload' || !yes || this.scriptSaid, 'a page of the person is left', question);
    }
  }
  /** Set while a script answers a question itself. */
  scriptSaid = false;

  private grants(ask: AskId, id: TabId, now: number): void {
    const asked = this.settled(ask);
    const tab = this.tab(id);
    must(asked.tab === undefined ? tab.fresh : asked.tab === id, 'a script gets another tab', { asked, id });
    must(this.jobs.has(asked.job), 'a script that is over gets a tab', asked);
    must(this.holder(id) === undefined || this.holder(id) === asked.job, 'two scripts in one tab', { asked, id });
    must(tab.why === undefined, 'a script gets a closed tab', { asked, id });
    const page = this.browser.tabs.get(id);
    const cut = this.browser.events.some((m) => 'event' in m && m.is.on === 'detached' && m.is.tab === id);
    const letGo = this.browser.replies.length > 0;
    must(!page || page.attached || cut || letGo, 'a script gets a tab that is not connected', { asked, id });
    tab.fresh = tab.givenUp = tab.isCopy = false;
    this.gets(id, asked.job, this.has.get(id)?.job === asked.job ? (this.has.get(id)?.since ?? now) : now);
    this.granted.push({ job: asked.job, tab: id });
  }

  private settled(ask: AskId): Asked {
    const asked = this.asks.get(ask);
    must(asked !== undefined, 'a request is answered twice', { ask });
    this.asks.delete(ask);
    return asked;
  }

  private refuses(ask: AskId, why: Refusal, now: number): void {
    const { job, tab: id, at } = this.settled(ask);
    if (why.is === 'over') return must(!this.jobs.has(job), 'a running script is told that it is over', { job });
    must(this.jobs.has(job), 'a script that is over is refused for another reason', why);
    if (why.is === 'no new tab') return;
    must(why.tab === id, 'a refusal about another tab', { why, id });
    const about = { why, now, ...this.tab(id) };
    if (why.is === 'in use') {
      must(now - at >= 10 * SECOND, 'refused before 10 s', about);
      must(why.by !== job && this.jobs.has(why.by), 'the named job does not have the tab', about);
      const holder = this.has.get(id);
      return must(!holder || (holder.job === why.by && holder.since === why.since), 'wrong job or time', about);
    }
    if (why.is === 'not connected') return must(why.why !== '', 'refused without a reason', about);
    if (why.is === 'silent') return;
    must(!this.browser.tabs.has(id), 'told that an open tab is gone', about);
    if (why.is === 'no such tab')
      return must(!this.tab(id).mine || this.tab(id).fresh, 'an own tab is forgotten', about);
    // Nobody was given this name, so nobody asks for it in earnest.
    if (this.tab(id).fresh) return;
    const { why: really, orWhy } = this.tab(id);
    if (why.is === 'closed') {
      // It was opened again, and this is about the tab that it became.
      if (this.reopened.has(id) || this.tab(id).back !== undefined) return;
      if (really === 'script' || really === 'person') {
        must(why.by === really || why.by === orWhy, 'told a wrong reason', about);
        this.saysWhere(id, why.address);
      }
      return;
    }
    // Only a browser that counts from the start again brings this about.
    if (why.is === 'number again') return must(false, 'told that a number was given twice', about);
    must(why.because === really || why.because === orWhy, 'told a wrong reason', about);
    this.saysWhere(id, why.address);
    if (why.is !== 'reopened') return;
    must(this.tab(why.now).ours && this.tab(why.now).why === undefined, 'sent to a tab that is not there', about);
  }

  private tells(job: JobId, fact: TabFact): void {
    must(this.jobs.has(job) || this.ending?.job === job, 'a script that is over is told something', fact);
    if (fact.is !== 'asked') return;
    const question = this.browser.asked.find(({ says }) => says === fact.says);
    must(question !== undefined, 'told of a question that no page asked', fact);
    const one = this.about(question);
    must(one.toldTo === undefined, 'a question is told twice', { fact, ...one });
    must(question.tab === fact.tab && question.kind === fact.kind, 'told of a question of another page', fact);
    must(one.owedTo === job || one.excused === true, 'told to the wrong script', { fact, ...one });
    const { givenUp, wasCut, why } = this.tab(fact.tab);
    const lostSight = fact.answer === 'unknown' && (givenUp || one.replaced || wasCut !== undefined);
    must(!one.closed || fact.answer === question.answer || lostSight, 'told a wrong answer', { fact, question });
    must(one.answered || one.closed || why !== undefined || fact.answer === 'unknown', 'guessed', fact);
    one.toldTo = job;
  }

  /** The script ended, and the core has said what it had to say. */
  over(job: JobId): void {
    for (const [question, one] of this.known)
      must(
        one.owedTo !== job || one.toldTo === job || one.excused === true || one.privateWhenClosed === true,
        'a question is not told',
        {
          question,
          ...one,
        },
      );
    for (const { job: of } of this.asks.values()) must(of !== job, 'a request of an ended script stays open');
    this.ending = undefined;
  }
  private free(id: TabId, now: number): void {
    this.has.delete(id);
    this.tab(id).used = now;
  }
}

const siteOf = (address: string): string => (/^https?:/.test(address) ? `${new URL(address).origin}/` : address);
