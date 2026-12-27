import { appendFileSync } from 'node:fs';
// The connection to one tab, as Playwright knows it. The browser may cut it, or it may be let go because nobody uses the
// tab: Playwright notices neither. Its next command connects again, and it is told what changed meanwhile.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Does, Json, JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { Owner, TabEvent, World } from '../browser.ts';
import { type Channel, ChannelEnded, TabGone } from '../channel.ts';
import { objectIn, textIn } from '../messages.ts';
import { Calls, wantsCalls } from './calls.ts';
import { Choosing, CHOOSING } from './choosing.ts';
import { openClosed } from './closed.ts';
import { Fetched } from './fetched.ts';
import { Frames, type Tree } from './frames.ts';
import { hideNames, sayIsMoved } from './inside.ts';
import type { Numbers } from './numbers.ts';
import { Own } from './own.ts';
import { within } from '../within.ts';
import { Setup, setsUp } from './setup.ts';
import { References } from './references.ts';
import { Use } from './use.ts';
import { type Child, Worlds } from './worlds.ts';

type Life =
  | { readonly is: 'ready' }
  | { readonly is: 'resting'; readonly after: Promise<unknown> }
  /** Events wait here until Playwright has been told what changed. */
  | { readonly is: 'returning'; readonly done: Promise<void>; later: Heard[] | null }
  | { readonly is: 'gone'; readonly why: Error };

export interface Heard {
  readonly method: string;
  readonly params: JsonObject;
  readonly child: Child;
}

export interface Outside {
  readonly channel: Channel;
  emit(session: string | null, method: string, params: JsonObject): void;
  report(event: TabEvent): void;
  askAgain(tab: TabId): void;
  asks(tab: TabId): Promise<void>;
  /** What the browser tells servers about the languages of the person. */
  languages(): Promise<string>;
  readonly numbers: Numbers;
  /** This page does not begin to draw. */
  push(line: Line): Promise<void>;
  readonly mark: string;
}

/**
 * A tab that nobody looks at draws two or three times a second, and clicks wait for that. A picture that is asked for all
 * the time keeps it drawing, however small.
 */
const TINY = { format: 'jpeg', quality: 1, maxWidth: 16, maxHeight: 16, everyNthFrame: 1 };

const FOCUS = 'tabctl-focus';
const FOCUSED = `(() => {
  let at = document.activeElement;
  while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
  return at;
})()`;

const TRIES = 4;
/**
 * The connection was there and was cut once more: a frame of another extension keeps coming back, or fills again on a slow
 * computer. That ends, and a script that waits for its page would otherwise wait for nothing.
 */
const CUT = /Detached while handling|Debugger is not attached|Cannot access a chrome-extension:/;
const CUT_AGAIN_MS = 10_000;
/** Commands that change nothing, so they can be sent again when the connection broke before their reply. */
const HARMLESS = /^(DOM\.(describe|resolve)Node|Page\.(getFrameTree|createIsolatedWorld|getLayoutMetrics))$/;

const notes: { tab: number; text: string }[] = [];
const open = new Map<number, { tab: number; text: string; at: number }>();
let numbers = 0;
const note = (tab: number, text: string): void => {
  notes.push({ tab, text: `${Date.now() % 1e6} ${text}` });
  if (notes.length > 6000) notes.splice(0, 3000);
};
const traced = (tab: number, text: string, reply: Promise<unknown>): void => {
  const n = ++numbers;
  open.set(n, { tab, text, at: Date.now() });
  note(tab, `> ${n} ${text}`);
  const over = (how: string) => () => {
    open.delete(n);
    note(tab, `< ${n} ${how}`);
  };
  reply.then(over('ok'), over('failed'));
};
setInterval(() => {
  for (const [n, { tab, text, at }] of open)
    if (Date.now() - at > 5000 && !/screencast/i.test(text)) {
      open.delete(n);
      const seen = notes.filter((one) => one.tab === tab && !/creencast/.test(one.text));
      const here = seen.findIndex((one) => one.text.includes(`> ${n} `));
      appendFileSync('/tmp/tabctl-debug.log', `UNANSWERED ${n} ${text}\n${seen.slice(Math.max(0, here - 25), here + 45).map((one) => '   ' + one.text).join('\n')}\n`);
    }
}, 1000).unref();

export class Line {
  readonly tab: TabId;
  readonly owner: Owner;
  readonly target: string;
  readonly session: string;
  readonly also = new Set<string>();
  readonly use: Use;
  readonly #outside: Outside;
  readonly #setup = new Setup();
  readonly #choosing = new Choosing(
    () => this.use.acts,
    (method, params, child) =>
      child === null ? this.#setup.send(method, params, this.#straight) : this.cdp(method, params, child),
  );
  readonly #own = new Own(
    (method, params, child) => this.cdp(method, params, child),
    async () => (this.connected ? this.#outside.push(this) : undefined),
  );
  readonly #worlds: Worlds;
  readonly #calls: Calls;
  readonly #frames: Frames;
  readonly references: References;
  readonly #fetched: Fetched;
  /** Frames of other sites that Playwright has heard of but does not know yet. */
  readonly #unknown = new Map<string, PromiseWithResolvers<void>>();
  #life: Life = { is: 'ready' };
  #went = '';
  #shown = 'about:blank';
  #isMoved = false;
  #wasSeen = false;

  constructor(tab: TabId, owner: Owner, does: Does, target: string, session: string, outside: Outside) {
    this.tab = tab;
    this.owner = owner;
    this.target = target;
    this.session = session;
    this.#outside = outside;
    const toPlaywright = {
      cdp: (method: string, params: JsonObject, child: Child) => this.cdp(method, params, child),
      emit: (method: string, params: JsonObject, child: Child) => this.#emit(method, params, child),
    };
    this.#worlds = new Worlds(toPlaywright, (child, frame) => this.#own.listen(child, frame, frame === this.target));
    this.#calls = new Calls(toPlaywright, this.#own, this.#worlds);
    this.#frames = new Frames(target, toPlaywright, this.#worlds);
    this.references = new References(
      toPlaywright.cdp,
      this.#worlds,
      () => [null, ...this.#frames.sessions()],
      outside.numbers,
    );
    this.#fetched = new Fetched({
      cdp: toPlaywright.cdp,
      setUp: (method, params) => this.#setup.send(method, params, this.#straight),
      sessions: () => [null, ...this.#frames.sessions()],
      languages: () => outside.languages(),
    });
    this.use = new Use(owner, does, () => this.#nowUsed());
    this.#own.start(null, this.use.acts);
    this.#draw();
    void this.#choosing.say(null).catch(() => {});
  }

  #attach(): Promise<{ readonly target: string }> {
    const { channel, mark } = this.#outside;
    return channel.ask('attach', { tab: this.tab, agents: this.owner === 'agents', does: this.use.does, mark });
  }
  async #nowUsed(): Promise<void> {
    // First, because a page that stands still takes nothing of the rest.
    this.#outside.askAgain(this.tab);
    const chooses = [null, ...this.#frames.sessions()].map((child) => this.#choosing.say(child));
    const others = this.connected ? [this.#own.use(this.use.acts), this.#attach()] : [];
    const said = Promise.allSettled([...chooses, ...others]);
    // A question to the person can stay open for hours. The page takes the rest once it goes on.
    await (this.use.acts ? said : Promise.race([said, this.#outside.asks(this.tab)]));
  }

  #commands = 0;
  readonly #straight = (method: string, params: JsonObject): Promise<JsonObject> => this.cdp(method, params);

  get connected(): boolean {
    return this.#life.is === 'ready';
  }
  /** Another one each time that the tab is connected. */
  get connection(): string {
    return this.#own.name;
  }

  /**
   * Keeps the page drawing. By itself a page behind does so only until its first input. After that Chrome gives no
   * picture of it, and in Vivaldi clicks wait for ever.
   */
  #draw(): void {
    this.#setup.note('Page.startScreencast', TINY);
    // refused where nothing can be drawn, such as behind a warning of the browser
    void this.cdp('Page.startScreencast', TINY).catch(() => {});
  }

  cdp(method: string, params: JsonObject = {}, child: Child = null): Promise<JsonObject> {
    const { channel } = this.#outside;
    const life = this.#life;
    const reply = channel.ask('cdp', {
      tab: this.tab,
      ...(child === null ? {} : { session: child }),
      method,
      params,
    });
    traced(this.tab, `${child ?? '-'} ${method} ${JSON.stringify(params).slice(0, 160)}`, reply);
    // The browser says so here before its event comes, and until then all that is sent would go nowhere, or too soon.
    reply.catch((error: unknown) => {
      if (this.#life === life && CUT.test(String(error))) this.cut();
    });
    return reply;
  }

  isFrame = (child: string): boolean => this.#frames.has(child);
  /** The session of a frame that runs apart from the page. */
  childOf = (frame: string): string | undefined =>
    this.#frames.sessions().find((child) => this.#frames.of(child) === frame);
  /** Frames of other sites, right in the page or in this frame of another site. */
  hasFramesIn = (child: Child): boolean => this.#frames.sessions().some((one) => this.#frames.parent(one) === child);
  isMainWorld = (child: Child, params: JsonObject): boolean => this.#worlds.isMain(child, params);
  draws = (ms: number): Promise<boolean | undefined> => this.#own.draws(ms);
  get firstDrawing(): Promise<void> | undefined {
    return this.#own.firstDrawing;
  }
  get hasDrawn(): boolean {
    return this.#own.hasDrawn;
  }
  readonly #frameOf = (child: Child): string => (child === null ? this.target : (this.#frames.of(child) ?? ''));
  get top(): World | undefined {
    return this.#own.top;
  }
  get first(): World | undefined {
    return this.#own.first;
  }
  /** Of the frame that has the focus in this document. */
  async inFocus({ session, world }: World): Promise<World | undefined> {
    const given = { contextId: world, expression: FOCUSED, objectGroup: FOCUS };
    const { objectId = null } = objectIn(await this.cdp('Runtime.evaluate', given, session), 'result');
    const said = await this.cdp('DOM.describeNode', { objectId }, session);
    void this.cdp('Runtime.releaseObjectGroup', { objectGroup: FOCUS }, session).catch(() => {});
    return this.#own.in(textIn(objectIn(said, 'node'), 'frameId'));
  }
  ownWorld(child: Child): number | undefined {
    return this.#worlds.own(child, this.#frameOf(child));
  }

  async openClosed(near: string, othersMs: number): Promise<void> {
    const around = {
      frameOf: this.#frameOf,
      world: (child: Child, frame: string) => this.#worlds.own(child, frame),
      cdp: (method: string, params: JsonObject, child: Child) => this.cdp(method, params, child),
    };
    const open = (child: Child): Promise<void> => this.#worlds.found(child).then(() => openClosed(around, child));
    const all = [null, ...this.#frames.sessions()];
    const own = all.find((child) => this.#worlds.own(child, near) !== undefined) ?? null;
    const others = all.filter((child) => child !== own).map(open);
    await Promise.all([open(own), within(othersMs, Promise.allSettled(others))]);
  }

  async inEveryFrame(expression: string, patience?: number): Promise<Json[]> {
    // A PDF gets a second document right after its first, and then the first has no answer.
    for (const end = Date.now() + 2_000; Date.now() < end; await sleep(10)) {
      const [page, ...frames] = await this.#inFrames(expression, patience);
      if (page) return [page, ...frames].flatMap((given) => given ?? []);
    }
    return [];
  }

  async #inFrames(expression: string, patience?: number): Promise<(readonly Json[] | undefined)[]> {
    await this.#worlds.found(null);
    const main = this.ownWorld(null);
    if (main === undefined) return [];
    const inOne = async (child: Child): Promise<PromiseSettledResult<JsonObject>[]> => {
      await this.#worlds.found(child);
      const worlds = this.#worlds.all(child).toSorted(([a], [b]) => Number(b === main) - Number(a === main));
      const params = { expression, returnByValue: true, awaitPromise: true };
      // a frame can go away at any time
      return Promise.allSettled(
        worlds.map(([contextId]) => this.cdp('Runtime.evaluate', { ...params, contextId }, child)),
      );
    };
    const apart = this.#frames
      .sessions()
      .map((child) => (patience === undefined ? inOne(child) : within(patience, inOne(child))));
    const done = await Promise.all([inOne(null), ...apart]);
    return done.flat().map((one) => {
      if (one?.status !== 'fulfilled' || one.value['exceptionDetails']) return undefined;
      const { value } = objectIn(one.value, 'result');
      return value === undefined ? [] : [value];
    });
  }

  /** Runs once the tab is connected, in the order it was asked for. At once if it is: no order may change here. */
  whenConnected<T>(run: () => Promise<T>): Promise<T> {
    if (this.#life.is === 'ready') return run();
    if (this.#life.is === 'gone') return Promise.reject(this.#life.why);
    return this.#comeBack().then(run);
  }

  get frames(): number {
    return this.#frames.count;
  }

  get url(): string | undefined {
    return this.#frames.url(this.target);
  }

  /** The browser shows a page of its own, because the one at `url` did not come. */
  get failed(): boolean {
    return this.#frames.failed(this.target);
  }
  get shown(): string {
    return this.#shown;
  }

  get wasSeen(): boolean {
    return this.#wasSeen;
  }

  ready(): Promise<void> | undefined {
    if (this.#life.is === 'ready' && this.#unknown.size === 0) return undefined;
    return this.whenConnected(() => this.#allKnown());
  }

  /** Without this a page has fewer frames for a moment than it shows. One that is stuck does not hold up the others. */
  async #allKnown(): Promise<void> {
    const late = sleep(2_000, 'late' as const, { ref: false });
    while (this.#unknown.size > 0) {
      const known = Promise.all([...this.#unknown.values()].map(({ promise }) => promise));
      if ((await Promise.race([known, late])) === 'late') return this.#unknown.clear();
    }
    // until Playwright has read the reply
    await new Promise((next) => setImmediate(next));
  }
  #known(child: string): void {
    this.#unknown.get(child)?.resolve();
    this.#unknown.delete(child);
  }

  /** How many commands of Playwright there were, those of the mouse and the keyboard apart. */
  get commands(): number {
    return this.#commands;
  }

  send(child: Child, method: string, asked: JsonObject): Promise<JsonObject> {
    this.#commands++;
    const wants = wantsCalls(method, asked);
    const said = this.references.goOn(method, this.#isMoved ? sayIsMoved(asked) : asked);
    const params = this.#calls.isOn ? hideNames(said) : said;
    const run = async (): Promise<JsonObject> => {
      if (wants !== undefined) {
        if (child === null) await this.#calls.turn(wants, [null, ...this.#frames.sessions()]);
        return {};
      }
      if (method === 'Page.createIsolatedWorld') return this.#worlds.create(child, params);
      if (method.startsWith('Fetch.')) return this.#fetched.send(method, params, child);
      if (method === CHOOSING) return this.#choosing.asked(params, child);
      if (child !== null) {
        const result = this.cdp(method, params, child);
        if (method === 'Page.getFrameTree') void result.finally(() => this.#known(child)).catch(() => {});
        this.references.count(method, params, await result);
        return result;
      }
      const result = await this.#setup.send(method, params, this.#straight);
      if (method === 'Page.stopScreencast') this.#draw();
      if (method === 'Page.getFrameTree') {
        this.#frames.know(result['frameTree'] as unknown as Tree);
        this.#noticeAddress();
      }
      this.references.count(method, params, result);
      return result;
    };
    const reply = this.whenConnected(run).catch((error: unknown) => {
      // The browser cut the connection in the middle. What was said for good has been said again meanwhile.
      if (this.#life.is === 'ready' || this.#life.is === 'gone' || child !== null) throw error;
      if (HARMLESS.test(method) || setsUp(method)) return this.whenConnected(run);
      throw error;
    });
    return this.#calls.isOn ? reply.finally(() => this.#calls.settled(method, child)) : reply;
  }

  pastWarning(address: string): Promise<() => Promise<void>> {
    return this.whenConnected(() => this.#fetched.past(address));
  }
  goesPast(address: string): boolean {
    return this.#fetched.isPast(address);
  }

  presses(): void {
    this.#isMoved = false;
  }

  /**
   * For what the page may not get twice, such as a click. Playwright repeats an action when its command fails, and the
   * browser cuts the connection as soon as the click brings a frame of another extension.
   * Undefined: that happened, the page has it, and only the reply is lost. Or it may not go out any more.
   * `again`: it never went out. Asked at once, so that nothing that comes after it does, and answered when it may.
   */
  async once(
    method: string,
    params: JsonObject,
    child: Child,
    again: () => Promise<boolean>,
  ): Promise<JsonObject | undefined> {
    for (;;)
      try {
        return await this.cdp(method, params, child);
      } catch (error) {
        if (!CUT.test(String(error))) throw error;
        if (String(error).includes('Detached while handling')) {
          await this.whenConnected(async () => {});
          return undefined;
        }
        if (!(await again())) return undefined;
      }
  }

  async hearConsole(on: boolean): Promise<void> {
    const method = on ? 'Runtime.enable' : 'Runtime.disable';
    await this.whenConnected(() => this.#setup.send(method, {}, this.#straight));
    await Promise.all(this.#frames.sessions().map((child) => this.cdp(method, {}, child).catch(() => {})));
  }

  hear(heard: Heard): void {
    // The browser's last words when it lets go. Playwright would answer them, and that connects the tab again.
    if (this.#life.is === 'resting') return;
    if (this.#life.is === 'returning' && this.#life.later) return void this.#life.later.push(heard);
    const { method, params, child } = heard;
    note(this.tab, `EVENT ${child ?? '-'} ${method} ${JSON.stringify(params).slice(0, 200)}`);
    // ours: Playwright learns of worlds from worlds.ts
    if (method.startsWith('Runtime.executionContext')) return;
    if (method === 'Fetch.requestPaused' && this.#fetched.hear(params, child)) return;
    if (method === 'Page.screencastFrame') this.#wasSeen = true;
    if (method === 'Page.frameNavigated' && child === null && !objectIn(params, 'frame')['parentId'])
      this.#wasSeen = false;
    if (method === 'Page.screencastFrame' && this.#setup.get('Page.startScreencast') === TINY) {
      const { sessionId = null } = params;
      void this.cdp('Page.screencastFrameAck', { sessionId }).catch(() => {});
    } else if (method === 'Target.attachedToTarget') this.#attached(params, child);
    else {
      if (method === 'Page.frameResized' && child === null) this.#isMoved = true;
      const said = method === 'Runtime.bindingCalled' ? this.#own.hear(child, params) : undefined;
      if (said?.what === 'called') return this.#calls.called(said);
      if (said) return said.what === 'drawn' ? undefined : this.#outside.report({ on: 'said', tab: this.tab, ...said });
      if (method === 'Page.frameNavigated' && child === null && !('parentId' in objectIn(params, 'frame')))
        this.#own.startOver();
      if (method === 'Target.detachedFromTarget') this.#known(textIn(params, 'sessionId'));
      this.#frames.hear(heard);
      this.#noticeAddress();
    }
  }

  #noticeAddress(): void {
    const { url } = this;
    if (url && !this.failed) this.#shown = url;
    if (!url || url === this.#went) return;
    this.#went = url;
    this.#outside.report({ on: 'went', tab: this.tab, url });
  }

  #attached(params: JsonObject, parent: Child): void {
    const session = textIn(params, 'sessionId');
    const info = objectIn(params, 'targetInfo');
    if (textIn(info, 'type') === 'iframe') {
      this.#own.start(session, this.use.acts);
      void this.#calls.start(session).catch(() => {});
      void this.#choosing.say(session).catch(() => {});
      this.#unknown.set(session, Promise.withResolvers());
      this.#fetched.joined(session);
      if (this.#setup.get('Runtime.enable')) void this.cdp('Runtime.enable', {}, session).catch(() => {});
      return this.#frames.runsApart(params, parent);
    }
    // Workers are let go at once: a page can notice that somebody stays connected to them. Leaving them out with the
    // filter of setAutoAttach stopped them from ever starting.
    void this.cdp('Runtime.runIfWaitingForDebugger', {}, session)
      .then(() => this.cdp('Target.detachFromTarget', { sessionId: session }, parent))
      .catch(() => {});
  }

  #emit(method: string, params: JsonObject, child: Child): void {
    this.#outside.emit(child ?? this.session, method, params);
    if (child === null) for (const session of this.also) this.#outside.emit(session, method, params);
  }

  letGo(): Promise<unknown> {
    if (this.#life.is === 'resting') return this.#life.after;
    if (this.#life.is === 'gone') return Promise.resolve();
    const detach = (): Promise<unknown> => this.#outside.channel.ask('detach', { tab: this.tab });
    const after = (this.connected ? this.references.keep().then(detach, detach) : detach()).catch(() => {});
    this.#life = { is: 'resting', after };
    return after;
  }

  /** The browser did it: another extension's frame, or the person pressed Cancel on its bar. */
  cut(): void {
    if (this.#life.is === 'ready') this.#life = { is: 'resting', after: Promise.resolve() };
  }

  end(why: Error): void {
    this.#life = { is: 'gone', why };
  }

  #comeBack(): Promise<void> {
    if (this.#life.is === 'returning') return this.#life.done;
    const after = this.#life.is === 'resting' ? this.#life.after : Promise.resolve();
    const { promise: done, resolve, reject } = Promise.withResolvers<void>();
    done.catch(() => {});
    const returning: Life = { is: 'returning', done, later: [] };
    this.#life = returning;
    void after.then(() => this.#connectAgain(returning)).then(resolve, reject);
    return done;
  }

  async #connectAgain(returning: Life): Promise<void> {
    const over = (): boolean => this.#life !== returning;
    const end = Date.now() + CUT_AGAIN_MS;
    for (let tried = 1; ; tried++)
      try {
        await this.#restore();
        if (over()) break;
        this.#life = { is: 'ready' };
        return;
      } catch (error) {
        if (over()) break;
        const gone = error instanceof TabGone || error instanceof ChannelEnded;
        const why = error instanceof Error ? error : Error(String(error));
        if (gone || (tried >= TRIES && !(CUT.test(why.message) && Date.now() < end))) {
          // the next who needs the tab tries again
          this.#life = gone ? { is: 'gone', why } : { is: 'resting', after: Promise.resolve() };
          if (!gone) this.#outside.report({ on: 'lost', tab: this.tab, why: why.message });
          throw why;
        }
        await sleep(60 * Math.min(tried, TRIES));
      }
    throw this.#life.is === 'gone' ? this.#life.why : Error('The tab was let go of while it was being connected.');
  }

  async #restore(): Promise<void> {
    // what came so far is still from the connection before
    if (this.#life.is === 'returning') this.#life.later = [];
    for (const child of this.#unknown.keys()) this.#known(child);
    await this.#attach();
    this.#own.start(null, this.use.acts);
    void this.#calls.start(null).catch(() => {});
    const cdp = this.#straight;
    const first = ['Page.enable', 'Target.setAutoAttach'];
    // The browser names the frames that run apart before it replies to the second.
    for (const method of first) await cdp(method, this.#setup.get(method) ?? {});
    const { frameTree } = await cdp('Page.getFrameTree', {});
    const life = this.#life;
    if (life.is !== 'returning') return;
    const later = life.later ?? [];
    const apart = later.filter(({ method }) => method === 'Target.attachedToTarget').map(({ params }) => params);
    const before = this.#frames.document(this.target);
    this.#frames.compare(frameTree as unknown as Tree, new Set(apart.map((to) => targetIn(to))));
    if (this.#frames.document(this.target) !== before) this.#own.startOver();
    life.later = null;
    this.#noticeAddress();
    for (const heard of later) this.hear(heard);
    await this.#setup.sayAgain(cdp, first);
  }
}

const targetIn = (params: JsonObject): string => textIn(objectIn(params, 'targetInfo'), 'targetId');
