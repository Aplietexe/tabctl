// Several agents type and click at once in a window of Vivaldi, in thousands of orders that chance makes up. Meanwhile the
// keyboard goes to another tab by itself, pages are busy, answers take long and connections are cut. The window is an
// imitation (test/system/browser-side/keyboard.test.ts has the real one), and its time goes on only when nothing else can
// happen. What sends the input is the real thing.
//
//   ORDERS=50000 node --test test/unit/program/orders.test.ts     more of them. SEED=2 begins somewhere else
//   EXAMPLE='<the counterexample>' node --test …                  only that one, and all that happens in it
import assert from 'node:assert/strict';
import { syncBuiltinESMExports } from 'node:module';
import { test } from 'node:test';
import timers, { setTimeout as sleep } from 'node:timers/promises';
import * as fc from 'fast-check';
import type { World } from '../../../src/program/browser.ts';
import { Input } from '../../../src/program/relay/input.ts';
import { KeyLost } from '../../../src/program/relay/keyboard.ts';
import { Line } from '../../../src/program/relay/line.ts';
import type { Child } from '../../../src/program/relay/worlds.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';

const { ORDERS = '2000', SEED = '1', EXAMPLE } = process.env;
const BEGIN = 1_000_000;
const log = (...all: unknown[]): void => {
  if (EXAMPLE) console.log(clock.now - BEGIN, ...all);
};

/** The time. It goes on only when nothing else can happen, and then to what is due next. */
const clock = {
  now: BEGIN,
  due: [] as { readonly at: number; readonly run: () => void }[],
  in(ms: number, run: () => void): object {
    const one = { at: clock.now + Math.max(1, ms), run };
    const place = clock.due.findIndex(({ at }) => at > one.at);
    clock.due.splice(place < 0 ? clock.due.length : place, 0, one);
    return one;
  },
  /** Not with `mock` of `node:test`: that one remembers each call. */
  takeOver(): () => void {
    const replace = <T extends object>(of: T, all: Partial<T>): (() => void) => {
      const before = Object.fromEntries(Object.keys(all).map((name) => [name, of[name as keyof T]]));
      Object.assign(of, all);
      return () => void Object.assign(of, before);
    };
    const now = (): number => clock.now;
    const all = [
      replace(Date, { now }),
      replace(performance, { now }),
      replace(globalThis, {
        setTimeout: ((run: () => void, ms: number) => clock.in(ms, run)) as never,
        clearTimeout: ((one: never) => void (clock.due = clock.due.filter((its) => its !== one))) as never,
      }),
      replace(timers, {
        setTimeout: ((ms: number, value?: unknown) => new Promise((done) => clock.in(ms, () => done(value)))) as never,
      }),
    ];
    syncBuiltinESMExports();
    return () => {
      for (const giveBack of all) giveBack();
      syncBuiltinESMExports();
    };
  },
  async until(isOver: () => boolean): Promise<void> {
    const end = clock.now + 180_000;
    for (;;) {
      await new Promise((done) => setImmediate(done));
      if (isOver()) return;
      const one = clock.due.shift();
      assert.ok(one && one.at < end, 'something waits without end');
      clock.now = one.at;
      one.run();
    }
  },
};

/** One of our script worlds in a document. Of a connection that was cut, the old one still listens. */
interface Listener {
  readonly world: number;
  /** It was there before the page, so nothing can keep an event from it. */
  readonly isFirst: boolean;
  deafUntil: number;
  shift: number;
  rest: number;
  moved: number;
}

/** What a process of the browser does, one after the other, and nothing while a page in it is busy. */
class Process {
  busyUntil = 0;
  #last: Promise<unknown> = Promise.resolve();
  run<T>(work: () => T): Promise<T> {
    const own = this.#last.then(async () => {
      while (Date.now() < this.busyUntil) await sleep(this.busyUntil - Date.now());
      return work();
    });
    this.#last = own.catch(() => {});
    return own;
  }
}

interface Doc {
  readonly around: Doc | undefined;
  readonly process: Process;
  session: string | null;
  readonly listeners: Listener[];
}

interface Heard {
  readonly id: string;
  /** In whose tab. */
  readonly tab: string;
  readonly doc: number;
  /** When the browser had it, and when the page. */
  readonly came: number;
  readonly at: number;
  /** Why it can be there although it is not for this tab. The last table of SPEC-EXTENDED.md has these limits. */
  readonly because?: string | undefined;
}

type Op =
  | { readonly does: 'key' | 'capital' | 'text' }
  | { readonly does: 'click' | 'focus'; readonly doc: number }
  | { readonly does: 'pause'; readonly ms: number };
interface Script {
  /** The frames in the page, each in the one before. True: of another site. */
  readonly frames: readonly boolean[];
  readonly ops: readonly Op[];
}
/** `ms` after a tab `by` began with one of its actions, so that it meets something. */
type Happens = { readonly by: number; readonly op: number; readonly ms: number; readonly tab: number } & (
  | { readonly is: 'steals' }
  | { readonly is: 'busy'; readonly doc: number; readonly takes: number }
  | { readonly is: 'cut'; readonly takes: number }
);

class Window {
  keyboard: Tab | undefined;
  readonly tabs: Tab[] = [];
  readonly heard: Heard[] = [];
  readonly #delays: readonly number[];
  #next = 0;
  #worlds = 0;
  #arrives = 0;
  constructor(delays: readonly number[]) {
    this.#delays = delays;
  }
  #delay = (): number => this.#delays[this.#next++ % this.#delays.length]!;
  later = (): Promise<void> => sleep(this.#delay());
  /** Commands of all tabs go through one channel, so they arrive in the order in which they were sent. */
  async arrives(): Promise<void> {
    this.#arrives = Math.max(this.#arrives, Date.now() + this.#delay());
    await sleep(this.#arrives - Date.now());
  }
  listener = (isFirst: boolean): Listener => ({
    world: ++this.#worlds,
    isFirst,
    deafUntil: 0,
    shift: 0,
    rest: 0,
    moved: 0,
  });
  hears(what: Heard): void {
    log('heard', JSON.stringify(what));
    this.heard.push(what);
  }
  give(to: Tab): void {
    if (to === this.keyboard) return;
    log('the keyboard is with', to.name);
    // A page counts as the one in front all the time. A frame of another site hears it.
    for (const { focused } of [this.keyboard, to].filter((one) => one !== undefined))
      if (focused.session !== null) for (const one of focused.listeners) one.moved++;
    this.keyboard = to;
  }
}

class Tab {
  readonly name: string;
  readonly docs: Doc[] = [];
  readonly line: Line;
  focused: Doc;
  /** When it got the focus. */
  since = 0;
  /** As far as the program knows. It hears late that the browser cut the connection, and first says a few things again. */
  isConnected = true;
  /** The browser takes its commands. */
  isAttached = true;
  /** From when to when its connection was away. */
  readonly cuts: { readonly from: number; readonly to: number }[] = [];
  /** When a page in it was last busy. */
  busy = 0;
  /** A document in it could not say what it heard, or took more than half a second for it. That is a limit too. */
  isSilent = false;
  stuck = 0;
  /** What came while the extension had no stops in the page: what the page asks for then opens a window of the browser. */
  readonly early: string[] = [];
  #connection = 0;
  /** The connection in which the extension has its stops. They go with it. */
  #stopped = -1;
  #commands = 0;
  #cut = Promise.withResolvers<never>();
  #isBack = Promise.withResolvers<void>();
  readonly #window: Window;

  constructor(window: Window, name: string, frames: readonly boolean[]) {
    this.#window = window;
    this.name = name;
    for (const isTheirs of [false, ...frames]) {
      const around = this.docs.at(-1);
      const process = around && !isTheirs ? around.process : new Process();
      const session = around ? (isTheirs ? `${name}:${this.docs.length}` : around.session) : null;
      this.docs.push({ around, process, session, listeners: [window.listener(true)] });
    }
    this.focused = this.docs[0]!;
    this.#cut.promise.catch(() => {});
    this.#isBack.resolve();
    this.line = this.#line();
  }

  focus(doc: Doc): void {
    if (doc === this.focused) return;
    for (const one of [this.focused, doc]) for (const listener of one.listeners) listener.moved++;
    this.focused = doc;
    this.since = Date.now();
  }
  async cut(ms: number): Promise<void> {
    if (!this.isConnected || !this.isAttached) return;
    this.isAttached = false;
    const from = Date.now();
    log(this.name, 'is cut for', ms);
    this.#cut.reject(Error());
    const heard = this.#window.later().then(() => this.#hearsOfCut());
    await sleep(ms);
    await heard;
    await this.#window.arrives();
    this.#cut = Promise.withResolvers();
    this.#cut.promise.catch(() => {});
    this.#connection++;
    for (const doc of this.docs.slice(1)) {
      // Our world in the page itself is found again. That in a frame is not.
      doc.listeners.push(this.#window.listener(false));
      if (doc.session !== null) doc.session = `${doc.session.split('#')[0]}#${this.#connection}`;
    }
    this.isAttached = true;
    for (let said = 0; said < 4; said++) await this.#window.later();
    this.isConnected = true;
    this.cuts.push({ from, to: Date.now() });
    this.#isBack.resolve();
  }

  #hearsOfCut(): void {
    if (!this.isConnected || this.isAttached) return;
    this.isConnected = false;
    this.#isBack = Promise.withResolvers();
  }

  /** The extension answers when its stops are there, and at once when it has no connection. */
  async getsStops(): Promise<void> {
    await this.#window.arrives();
    const [connection, isAttached] = [this.#connection, this.isAttached];
    await this.#window.later();
    if (isAttached && connection === this.#connection) this.#stopped = connection;
  }

  /** The focus by a script. */
  async asks(doc: Doc): Promise<void> {
    this.#commands++;
    await this.#window.arrives();
    await doc.process.run(() => this.focus(doc));
    await this.#window.later();
  }

  /** `doc` had the focus when the browser handed the key to its process. */
  types(doc: Doc, kind: 'shift' | 'rest', id: string, came: number): void {
    const at = this.focused.process === doc.process ? this.focused : doc;
    for (const one of at.listeners) {
      if (came < one.deafUntil) return;
      one[kind]++;
    }
    const [now, deep] = [Date.now(), this.docs.indexOf(at)];
    const isBusy = deep > 0 && now < this.busy + 500 && 'the page around the frame is busy';
    const isStuck = now >= came + 1_900 && id.startsWith('text') && 'it was stuck so long';
    const isNew = now < this.since + 1_000 && 'the focus is new there';
    this.#window.hears({
      id,
      tab: this.name,
      doc: deep,
      came,
      at: now,
      because: isBusy || isNew || isStuck || undefined,
    });
  }
  #clicks(doc: Doc, type: string, id: string): void {
    if (type === 'mousePressed') {
      this.focus(doc);
      for (const one of doc.listeners) one.deafUntil = 0;
    }
    this.#window.hears({ id, tab: this.name, doc: this.docs.indexOf(doc), came: 0, at: Date.now() });
  }

  /** What a command does and when it is answered. */
  async #does(method: string, params: JsonObject, child: Child, browser: { hasIt: boolean }): Promise<JsonObject> {
    const {
      x = 0,
      type,
      code,
      key,
      text,
      expression = '',
      contextId = 0,
    } = params as { readonly [name: string]: never } & {
      readonly x?: number;
      readonly contextId?: number;
      readonly expression?: string;
    };
    const connection = this.#connection;
    const isThere = (): boolean => this.isAttached && connection === this.#connection;
    if (method === 'Runtime.evaluate') {
      const doc = this.docs.find(
        (one) => one.session === child && one.listeners.some((its) => its.world === contextId),
      );
      if (!doc) throw Error('Cannot find context with specified id');
      const value = await doc.process.run(() => (isThere() ? this.#evaluates(doc, contextId, expression) : undefined));
      await this.#window.later();
      return { result: value === undefined ? {} : { value } };
    }
    if (!method.startsWith('Input.')) return this.#window.later().then(() => ({}));
    browser.hasIt = true;
    if (type === 'mousePressed') this.#window.give(this);
    const id = `${code ?? text} ${type ?? 'text'}`;
    // Without a name it is a click beside the page, which only brings the keyboard.
    if (this.#stopped !== connection && type !== 'mouseMoved' && (code ?? text)) this.early.push(id);
    const to = this.#window.keyboard ?? this;
    const isKey = /Key|Text/.test(method);
    // One that is let go counts as hidden, and hears no keys.
    const doc = isKey ? (to.isConnected ? to.focused : undefined) : this.docs[x];
    const now = Date.now();
    await doc?.process.run(() =>
      isKey ? to.types(doc, key === 'Shift' ? 'shift' : 'rest', id, now) : this.#clicks(doc, type!, id),
    );
    await this.#window.later();
    return {};
  }

  /** As src/page/own-world/keys.ts does it. */
  #evaluates(doc: Doc, world: number, expression: string): JsonObject | null | undefined {
    const [, given] = /tabctlKeys\?\.\((.*)\)/.exec(expression) ?? [];
    if (given === undefined) return undefined;
    const listener = doc.listeners.find((one) => one.world === world)!;
    const [deafFor] = given.split(', ');
    if (deafFor !== 'undefined') listener.deafUntil = Number(deafFor) && Date.now() + Number(deafFor);
    const { shift, rest, moved } = listener;
    if (this.#wayTo(this.focused).includes(doc) && doc !== this.focused) return { isInFrame: true, moved };
    this.isSilent ||= !listener.isFirst;
    return listener.isFirst ? { shift, rest, moved } : null;
  }
  #wayTo(doc: Doc): Doc[] {
    return doc.around ? [...this.#wayTo(doc.around), doc] : [doc];
  }
  #worldOf(doc: Doc): World {
    return { session: doc.session, world: doc.listeners.at(-1)!.world };
  }

  async #cdp(method: string, params: JsonObject = {}, child: Child = null): Promise<JsonObject> {
    const what = `${this.name} ${child} ${method} ${JSON.stringify(params).slice(0, 130)}`;
    // Only then does it matter whether the tab is connected: it can be again between two that were sent at once.
    await this.#window.arrives();
    log(this.isAttached ? '→' : 'refused', what);
    if (!this.isAttached) throw Error('Debugger is not attached to the tab.');
    const browser = { hasIt: !method.startsWith('Input.') };
    const isCut = this.#cut.promise.catch(() => {
      throw Error(browser.hasIt ? 'Detached while handling command.' : 'Debugger is not attached to the tab.');
    });
    const own = Promise.race([this.#does(method, params, child, browser), isCut]);
    own.then(
      (said) => log('  ←', what, JSON.stringify(said)),
      (error) => log('  ✗', what, String(error)),
    );
    return own;
  }

  #line(): Line {
    const line = {
      tab: this.name,
      owner: 'agents',
      firstDrawing: undefined,
      first: this.#worldOf(this.docs[0]!),
      top: this.#worldOf(this.docs[0]!),
      hasFramesIn: () => false,
      isFrame: () => false,
      ownWorld: () => undefined,
      asks: () => new Promise<void>(() => {}),
      inEveryFrame: async () => [],
      presses: () => {},
      cut: () => this.#hearsOfCut(),
      inFocus: async ({ world }: World) => {
        await line.cdp('Runtime.callFunctionOn');
        const way = this.#wayTo(this.focused);
        const next = way[way.findIndex((doc) => doc.listeners.some((one) => one.world === world)) + 1];
        return next && this.#worldOf(next);
      },
      cdp: (...given: Parameters<Line['cdp']>) => {
        const reply = this.#cdp(...given);
        reply.catch(() => this.#hearsOfCut());
        return reply;
      },
      whenConnected: async (run: () => Promise<unknown>) => {
        while (!this.isConnected) await this.#isBack.promise;
        return run();
      },
      once: (...given: Parameters<Line['once']>) => Line.prototype.once.apply(line as unknown as Line, given),
    };
    Object.defineProperties(line, {
      connected: { get: () => this.isConnected },
      connection: { get: () => String(this.#connection) },
      commands: { get: () => this.#commands },
    });
    return line as unknown as Line;
  }
}

/** What became of one thing that a script did. */
interface Did {
  readonly id: string;
  readonly op: Op;
  readonly tab: Tab;
  readonly wasSilent: boolean;
  /** When its script began with it. */
  readonly from: number;
  readonly failed: unknown;
}

async function play(scripts: readonly Script[], happens: readonly Happens[], delays: readonly number[]) {
  clock.due.length = 0;
  const window = new Window(delays);
  for (const [i, { frames }] of scripts.entries()) window.tabs.push(new Tab(window, `tab ${i}`, frames));
  const channel = {
    ask: async (op: string, { tab, method, params }: { tab: string; method: string; params: JsonObject }) => {
      const its = window.tabs.find(({ name }) => name === tab)!;
      if (op === 'cdp') return its.line.cdp(method, params);
      await its.getsStops();
      return {};
    },
  };
  const drawn = { forInput: async () => {}, forWheel: async () => {}, wake: async () => true };
  const lines = () => window.tabs.map(({ line }) => line);
  const outside = { vivaldi: true, drawn, channel, report: () => {}, isConnected: () => true, lines };
  const input = new Input(outside as unknown as ConstructorParameters<typeof Input>[0]);
  const did: Did[] = [];
  let count = 0;
  const happen = (one: Happens): void => {
    const tab = window.tabs[one.tab % window.tabs.length]!;
    if (one.is === 'steals') window.give(tab);
    if (one.is === 'cut') void tab.cut(one.takes);
    // Not known either is what a page got that says nothing for 3 s.
    if (one.is !== 'busy' || Date.now() < tab.busy + 3_000) return;
    tab.busy = Date.now() + one.takes;
    if (one.takes > 450) [tab.isSilent, tab.stuck] = [true, tab.busy];
    tab.docs[one.doc % tab.docs.length]!.process.busyUntil = tab.busy;
  };
  const works = scripts.map(async ({ ops }, i) => {
    const tab = window.tabs[i]!;
    const send = (method: string, params: JsonObject) =>
      tab.line.whenConnected(() => input.send(tab.line, null, `Input.${method}`, params));
    const mouse = (type: string, x: number, text: string) => send('dispatchMouseEvent', { type, x, y: 1, text });
    for (const [at, op] of ops.entries()) {
      for (const one of happens)
        if (one.by % scripts.length === i && one.op % ops.length === at) void sleep(one.ms).then(() => happen(one));
      const id = `${op.does} ${++count}`;
      const from = clock.now;
      tab.isSilent = from < tab.stuck;
      let failed: unknown;
      try {
        if (op.does === 'pause') await sleep(op.ms);
        else if (op.does === 'text') await send('insertText', { text: id });
        else if (op.does === 'focus') await tab.asks(tab.docs[op.doc % tab.docs.length]!);
        else if (op.does === 'click') {
          const x = op.doc % tab.docs.length;
          // Playwright sends all three at once.
          await Promise.all(['mouseMoved', 'mousePressed', 'mouseReleased'].map((type) => mouse(type, x, id)));
        } else
          for (const type of ['keyDown', 'keyUp'])
            await send('dispatchKeyEvent', { type, key: op.does === 'capital' ? 'A' : 'a', code: id });
      } catch (error) {
        failed = error;
      }
      log(tab.name, id, 'is done', failed ?? '');
      did.push({ id, op, tab, wasSilent: tab.isSilent, from, failed });
    }
  });
  let isOver = false;
  void Promise.all(works).then(() => (isOver = true));
  await clock.until(() => isOver);
  const end = clock.now + 5_000;
  // A page can still be busy.
  await clock.until(() => clock.due.length === 0 || clock.now > end);
  return { window, did };
}

/** That a page hears a key of another tab is a limit then. */
function isKnown(window: Window, { tab, because, came, at }: Heard): boolean {
  const { cuts } = window.tabs.find(({ name }) => name === tab)!;
  // Nobody could tell it to hear nothing.
  return because !== undefined || cuts.some(({ from, to }) => from <= at && to + 500 > came);
}

/** It heard one of another tab instead, which is a limit then, and its own counts as heard. */
const isTaken = (window: Window, { tab, from }: Did, mine: ReadonlySet<string>): boolean =>
  window.heard.some((heard) => {
    const isTheirs = heard.tab === tab.name && !mine.has(nameOf(heard)) && !isShift(heard);
    return isTheirs && heard.at >= from && isKnown(window, heard);
  });

const nameOf = ({ id }: Heard): string => id.split(' ').slice(0, 2).join(' ');
const isShift = ({ id }: Heard): boolean => id === 'ShiftLeft rawKeyDown';
function wrongs({ window, did }: Awaited<ReturnType<typeof play>>): string[] {
  const wrong: string[] = [];
  const says = (what: string, { id, tab }: Did): void => void wrong.push(`${what}: ${id} of ${tab.name}`);
  for (const one of did) {
    const { op, id, tab, failed } = one;
    if (failed !== undefined && !(failed instanceof KeyLost))
      says(failed instanceof Error ? failed.message : 'unexpected failure', one);
    if (op.does === 'pause' || op.does === 'focus') continue;
    const isClick = op.does === 'click';
    const type = isClick ? 'mousePressed' : op.does === 'text' ? 'text' : 'keyDown';
    const all = window.heard.filter((heard) => heard.id === `${id} ${type}`);
    const own = all.filter((heard) => heard.tab === tab.name);
    const others = all.filter((heard) => heard.tab !== tab.name && (isClick || !isKnown(window, heard)));
    if (others.length > 0) says('in another tab', one);
    if (own.length > 1) says('twice', one);
    const isLost = own.length === 0 && failed === undefined && !one.wasSilent;
    const mine = new Set(did.filter((its) => its.tab === tab).map(({ id }) => id));
    if (isLost && (isClick || !isTaken(window, one, mine))) says('lost, and said to be done', one);
    if (isClick) {
      const steps = window.heard.filter((heard) => heard.id.startsWith(`${id} `) && !heard.id.endsWith('Moved'));
      const order = steps.map((heard) => `${heard.id.split(' ').at(-1)} ${heard.doc}`).join();
      const doc = op.doc % tab.docs.length;
      if (failed === undefined && order !== `mousePressed ${doc},mouseReleased ${doc}`) says(`as ${order}`, one);
    }
  }
  for (const { name, cuts, early } of window.tabs) {
    if (early.length > 0) wrong.push(`before the stops in ${name}: ${early.join()}`);
    const heard = window.heard.filter(({ tab }) => tab === name);
    const mine = did.filter(({ tab, failed }) => tab.name === name && failed === undefined).map(({ id }) => id);
    const begun = heard.filter(({ id }) => / (keyDown|text|mousePressed)$/.test(id));
    const order = begun.map((one) => mine.indexOf(nameOf(one))).filter((at) => at >= 0);
    // What a busy page has when its connection is cut counts as done.
    if (cuts.length === 0 && order.some((at, i) => at < (order[i - 1] ?? 0)))
      wrong.push(`in another order in ${name}: ${order.join()}`);
    for (const [i, one] of heard.entries())
      if (
        i > 0 &&
        isShift(one) &&
        !isKnown(window, one) &&
        heard[i - 1]!.id.replace(/Down$/, 'Up') === heard[i + 1]?.id
      )
        wrong.push(`Shift after its letter in ${name}`);
    const shifts = heard.filter((one) => isShift(one) && !isKnown(window, one)).length;
    if (shifts > did.filter(({ op, tab }) => op.does === 'capital' && tab.name === name).length)
      wrong.push(`Shift is down ${shifts} times in ${name}`);
  }
  return wrong;
}

const op = (docs: fc.Arbitrary<number>): fc.Arbitrary<Op> =>
  fc.oneof(
    { weight: 4, arbitrary: fc.record({ does: fc.constantFrom('key', 'text', 'capital') }) },
    { weight: 2, arbitrary: fc.record({ does: fc.constantFrom('click', 'focus'), doc: docs }) },
    { weight: 1, arbitrary: fc.record({ does: fc.constant('pause'), ms: fc.nat(1_200) }) },
  ) as fc.Arbitrary<Op>;
const script: fc.Arbitrary<Script> = fc.record({
  frames: fc.array(fc.boolean(), { maxLength: 2 }),
  ops: fc.array(op(fc.nat(2)), { minLength: 1, maxLength: 8 }),
});
const when = {
  ms: fc.oneof({ weight: 3, arbitrary: fc.nat(40) }, { weight: 1, arbitrary: fc.nat(1_200) }),
  tab: fc.nat(2),
};
const takes = fc.oneof(fc.integer({ min: 5, max: 60 }), fc.integer({ min: 60, max: 2_500 }));
const event = fc.oneof(
  { weight: 3, arbitrary: fc.record({ ...when, is: fc.constant('steals' as const) }) },
  { weight: 1, arbitrary: fc.record({ ...when, is: fc.constant('busy' as const), doc: fc.nat(2), takes }) },
  { weight: 2, arbitrary: fc.record({ ...when, is: fc.constant('cut' as const), takes }) },
);
/** Most faults need two or three at once. */
const happens: fc.Arbitrary<Happens[]> = fc
  .array(fc.record({ by: fc.nat(2), op: fc.nat(7), all: fc.array(event, { minLength: 1, maxLength: 4 }) }), {
    maxLength: 4,
  })
  .map((all) => all.flatMap(({ all, ...at }) => all.map((one) => ({ ...at, ...one }))));
/** Two of these make a question and its answer. Longer than the 100 ms of the keyboard, and the page counts as busy. */
const delays = fc.array(
  fc.oneof({ weight: 12, arbitrary: fc.nat(3) }, { weight: 2, arbitrary: fc.integer({ min: 5, max: 45 }) }),
  { minLength: 7, maxLength: 40 },
);

type Order = [Script[], Happens[], number[]];

const SHIFT_RELEASE_AFTER_TURN: Order = [
  [
    { frames: [false], ops: [{ does: 'click', doc: 1 }, { does: 'key' }, { does: 'key' }, { does: 'key' }] },
    { frames: [], ops: [{ does: 'capital' }, { does: 'click', doc: 0 }, { does: 'key' }] },
    { frames: [], ops: [{ does: 'key' }, { does: 'key' }] },
  ],
  [
    { by: 0, op: 3, ms: 4, tab: 0, is: 'steals' },
    { by: 0, op: 0, ms: 252, tab: 1, is: 'cut', takes: 60 },
    { by: 0, op: 0, ms: 449, tab: 0, is: 'cut', takes: 5 },
  ],
  [0, 0, 0, 0, 2, 0, 0, 37, 26, 0, 22, 0, 0, 3, 0, 3, 0, 31, 0, 0],
];

/** Orders that were wrong once and that chance finds only in ten thousands. */
const RARE: Order[] = [
  // The release of the mouse before its press, which had to go out again. Also when the connection is back just then.
  [
    [
      { frames: [], ops: [{ does: 'key' }] },
      { frames: [], ops: [{ does: 'key' }, { does: 'key' }] },
      { frames: [], ops: [{ does: 'click', doc: 0 }, { does: 'key' }] },
    ],
    [
      { by: 0, op: 0, ms: 10, tab: 2, is: 'busy', doc: 0, takes: 1_181 },
      { by: 0, op: 0, ms: 7, tab: 0, is: 'cut', takes: 60 },
      { by: 1, op: 1, ms: 0, tab: 2, is: 'cut', takes: 999 },
    ],
    [5, 9, 0, 0, 0, 0, 2],
  ],
  // That too, when the release goes out while the connection is being made again.
  [
    [
      { frames: [], ops: [{ does: 'pause', ms: 2 }, { does: 'key' }] },
      { frames: [], ops: [{ does: 'key' }] },
      { frames: [], ops: [{ does: 'click', doc: 0 }] },
    ],
    [{ by: 0, op: 0, ms: 7, tab: 2, is: 'cut', takes: 5 }],
    [0, 0, 0, 0, 5, 0, 0, 12, 0, 0, 0, 0, 0, 0, 0],
  ],
  // A key that went out before the extension had its stops in the page: the connection was cut again while it had its turn.
  [
    [
      { frames: [], ops: [{ does: 'key' }, { does: 'key' }] },
      { frames: [], ops: [{ does: 'key' }] },
    ],
    [
      { by: 0, op: 0, ms: 18, tab: 0, is: 'cut', takes: 5 },
      { by: 0, op: 0, ms: 0, tab: 0, is: 'cut', takes: 5 },
    ],
    [0, 0, 0, 0, 0, 0, 5, 0, 5, 0],
  ],
  // A letter before its Shift.
  [
    [
      { frames: [], ops: [{ does: 'capital' }, { does: 'pause', ms: 0 }, { does: 'key' }, { does: 'pause', ms: 0 }] },
      { frames: [], ops: [{ does: 'key' }, { does: 'key' }] },
    ],
    [
      { by: 1, op: 7, ms: 0, tab: 0, is: 'busy', doc: 0, takes: 1_001 },
      { by: 1, op: 7, ms: 0, tab: 0, is: 'cut', takes: 60 },
      { by: 0, op: 0, ms: 30, tab: 0, is: 'cut', takes: 987 },
      { by: 0, op: 0, ms: 9, tab: 0, is: 'cut', takes: 5 },
    ],
    [0, 0, 0, 5, 0, 0, 0, 0, 3, 0, 0, 0, 5, 0, 16, 0, 0, 0, 0, 0, 0, 0],
  ],
  // A key that no page heard and that counted as typed, because the question about it was cut twice.
  [
    [
      { frames: [], ops: [{ does: 'key' }] },
      { frames: [], ops: [{ does: 'key' }] },
    ],
    [
      { by: 0, op: 0, ms: 11, tab: 0, is: 'cut', takes: 5 },
      { by: 0, op: 0, ms: 4, tab: 1, is: 'steals' },
      { by: 0, op: 0, ms: 17, tab: 0, is: 'cut', takes: 60 },
    ],
    [0, 3, 0, 0, 0, 0, 0],
  ],
  SHIFT_RELEASE_AFTER_TURN,
  // A key and a text in a frame of another tab, which was only just being told that it must hear nothing.
  ...(['key', 'text'] as const).map((does): Order => [
    [
      {
        frames: [false],
        ops: [
          { does: 'click', doc: 0 },
          { does: 'focus', doc: 1 },
          { does: 'key' },
          { does: 'pause', ms: 467 },
          { does: 'click', doc: 0 },
        ],
      },
      { frames: [], ops: [{ does: 'capital' }, { does }, { does: 'key' }] },
    ],
    [
      { by: 1, op: 1, ms: 0, tab: 0, is: 'steals' },
      { by: 0, op: 1, ms: 13, tab: 1, is: 'cut', takes: 1_018 },
    ],
    [0, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 5],
  ]),
];

test('each key and each click is in its own tab, once and in order, and nothing waits without end', async () => {
  const giveBack = clock.takeOver();
  try {
    if (EXAMPLE) return assert.deepEqual(wrongs(await play(...(JSON.parse(EXAMPLE) as Parameters<typeof play>))), []);
    await fc.assert(
      fc.asyncProperty(
        fc.array(script, { minLength: 2, maxLength: 3 }),
        happens,
        delays,
        async (scripts, all, some) => {
          assert.deepEqual(wrongs(await play(scripts, all, some)), []);
        },
      ),
      { numRuns: Number(ORDERS), seed: Number(SEED), examples: RARE },
    );
  } finally {
    giveBack();
  }
});
