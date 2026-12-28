// Several agents type and click at once. Pages are busy, answers take long and connections are cut. Time in this
// imitation goes on only when nothing else can happen. What sends the input is the real thing.
//
//   ORDERS=50000 node --test test/unit/program/orders.test.ts     more of them. SEED=2 begins somewhere else
//   EXAMPLE='<the counterexample>' node --test …                  only that one, and all that happens in it
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { Input } from '../../../src/program/relay/input.ts';
import { Line } from '../../../src/program/relay/line.ts';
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
  sleep(ms: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const one = { at: clock.now + Math.max(1, ms), run: resolve };
    const place = clock.due.findIndex(({ at }) => at > one.at);
    clock.due.splice(place < 0 ? clock.due.length : place, 0, one);
    return promise;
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

/** What a process of the browser does, one after the other, and nothing while a page in it is busy. */
class Process {
  busyUntil = 0;
  #last: Promise<unknown> = Promise.resolve();
  run<T>(work: () => T): Promise<T> {
    const own = this.#last.then(async () => {
      while (clock.now < this.busyUntil) await clock.sleep(this.busyUntil - clock.now);
      return work();
    });
    this.#last = own.catch(() => {});
    return own;
  }
}

interface Heard {
  readonly id: string;
  /** In whose tab. */
  readonly tab: string;
  readonly doc: number;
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
  | { readonly is: 'busy'; readonly doc: number; readonly takes: number }
  | { readonly is: 'cut'; readonly takes: number }
);

class Window {
  readonly tabs: Tab[] = [];
  readonly heard: Heard[] = [];
  readonly #delays: readonly number[];
  #next = 0;
  #arrives = 0;
  constructor(delays: readonly number[]) {
    this.#delays = delays;
  }
  #delay = (): number => this.#delays[this.#next++ % this.#delays.length]!;
  later = (): Promise<void> => clock.sleep(this.#delay());
  /** Commands of all tabs go through one channel, so they arrive in the order in which they were sent. */
  async arrives(): Promise<void> {
    this.#arrives = Math.max(this.#arrives, clock.now + this.#delay());
    await clock.sleep(this.#arrives - clock.now);
  }
}

class Tab {
  readonly name: string;
  readonly docs: Process[] = [];
  readonly line: Line;
  #focused = 0;
  /** As far as the program knows. It hears late that the browser cut the connection, and first says a few things again. */
  isConnected = true;
  /** The browser takes its commands. */
  isAttached = true;
  wasCut = false;
  /** What came while the extension had no stops in the page: what the page asks for then opens a window of the browser. */
  readonly early: string[] = [];
  #connection = 0;
  /** The connection in which the extension has its stops. They go with it. */
  #stopped = -1;
  #cut = Promise.withResolvers<never>();
  #isBack = Promise.withResolvers<void>();
  readonly #window: Window;

  constructor(window: Window, name: string, frames: readonly boolean[]) {
    this.#window = window;
    this.name = name;
    for (const isTheirs of [false, ...frames]) {
      const around = this.docs.at(-1);
      this.docs.push(around && !isTheirs ? around : new Process());
    }
    this.#cut.promise.catch(() => {});
    this.#isBack.resolve();
    this.line = this.#line();
  }

  async cut(ms: number): Promise<void> {
    if (!this.isConnected || !this.isAttached) return;
    this.isAttached = false;
    this.wasCut = true;
    log(this.name, 'is cut for', ms);
    this.#cut.reject(Error());
    const heard = this.#window.later().then(() => this.#hearsOfCut());
    await clock.sleep(ms);
    await heard;
    await this.#window.arrives();
    this.#cut = Promise.withResolvers();
    this.#cut.promise.catch(() => {});
    this.#connection++;
    this.isAttached = true;
    for (let said = 0; said < 4; said++) await this.#window.later();
    this.isConnected = true;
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

  async focus(doc: number): Promise<void> {
    await this.#window.arrives();
    await this.docs[doc]!.run(() => (this.#focused = doc));
    await this.#window.later();
  }

  async #cdp(method: string, params: JsonObject = {}): Promise<JsonObject> {
    // The connection can be back between two commands sent at once.
    await this.#window.arrives();
    log(this.name, this.isAttached ? 'received' : 'refused', method, params);
    if (!this.isAttached) throw Error('Debugger is not attached to the tab.');
    const { type, code, text, x } = params;
    const input = method.startsWith('Input.');
    const doc = !input ? 0 : typeof x === 'number' ? x : this.#focused;
    const label = code ?? text;
    const id = `${typeof label === 'string' ? label : ''} ${typeof type === 'string' ? type : 'text'}`;
    if (input && this.#stopped !== this.#connection) this.early.push(id);
    const done = this.docs[doc]!.run(() => {
      if (!input) return;
      if (type === 'mousePressed') this.#focused = doc;
      this.#window.heard.push({ id, tab: this.name, doc });
      log(this.name, 'heard', id, doc);
    });
    // Chrome already took the command. Even if its reply is lost, the page still gets it.
    const cut = this.#cut.promise.catch(() => {
      throw Error('Detached while handling command.');
    });
    await Promise.race([done.then(() => this.#window.later()), cut]);
    return {};
  }

  #line(): Line {
    const line = {
      tab: this.name,
      owner: 'agents',
      top: { session: null, world: 1 },
      hasFramesIn: () => false,
      presses: () => {},
      cdp: (method: string, params: JsonObject) => {
        const reply = this.#cdp(method, params);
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
    });
    return line as unknown as Line;
  }
}

/** What became of one thing that a script did. */
interface Did {
  readonly id: string;
  readonly op: Op;
  readonly tab: Tab;
  readonly failed: unknown;
}

async function play(scripts: readonly Script[], happens: readonly Happens[], delays: readonly number[]) {
  clock.due.length = 0;
  const window = new Window(delays);
  for (const [i, { frames }] of scripts.entries()) window.tabs.push(new Tab(window, `tab ${i}`, frames));
  const channel = {
    ask: async (_: string, { tab }: { tab: string }) => {
      await window.tabs.find(({ name }) => name === tab)!.getsStops();
      return {};
    },
  };
  const outside = { channel, report: () => {} };
  const input = new Input(outside as unknown as ConstructorParameters<typeof Input>[0]);
  const did: Did[] = [];
  let count = 0;
  const happen = (one: Happens): void => {
    const tab = window.tabs[one.tab % window.tabs.length]!;
    if (one.is === 'cut') void tab.cut(one.takes);
    else {
      const process = tab.docs[one.doc % tab.docs.length]!;
      process.busyUntil = Math.max(process.busyUntil, clock.now + one.takes);
    }
  };
  const works = scripts.map(async ({ ops }, i) => {
    const tab = window.tabs[i]!;
    const send = (method: string, params: JsonObject) =>
      tab.line.whenConnected(() => input.send(tab.line, null, `Input.${method}`, params));
    const mouse = (type: string, x: number, text: string) => send('dispatchMouseEvent', { type, x, y: 1, text });
    for (const [at, op] of ops.entries()) {
      for (const one of happens)
        if (one.by % scripts.length === i && one.op % ops.length === at)
          void clock.sleep(one.ms).then(() => happen(one));
      const id = `${op.does} ${++count}`;
      let failed: unknown;
      try {
        if (op.does === 'pause') await clock.sleep(op.ms);
        else if (op.does === 'text') await send('insertText', { text: id });
        else if (op.does === 'focus') await tab.focus(op.doc % tab.docs.length);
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
      did.push({ id, op, tab, failed });
    }
  });
  let isOver = false;
  void Promise.all(works).then(() => (isOver = true));
  await clock.until(() => isOver);
  // Some input that lost its reply may still be on its way to a busy page.
  await clock.until(() => clock.due.length === 0);
  return { window, did };
}

const nameOf = ({ id }: Heard): string => id.split(' ').slice(0, 2).join(' ');
const isShift = ({ id }: Heard): boolean => id === 'ShiftLeft rawKeyDown';
function wrongs({ window, did }: Awaited<ReturnType<typeof play>>): string[] {
  const wrong: string[] = [];
  const says = (what: string, { id, tab }: Did): void => void wrong.push(`${what}: ${id} of ${tab.name}`);
  for (const one of did) {
    const { op, id, tab, failed } = one;
    if (failed !== undefined) says(failed instanceof Error ? failed.message : 'unexpected failure', one);
    if (op.does === 'pause' || op.does === 'focus') continue;
    const isClick = op.does === 'click';
    const type = isClick ? 'mousePressed' : op.does === 'text' ? 'text' : 'keyDown';
    const all = window.heard.filter((heard) => heard.id === `${id} ${type}`);
    const own = all.filter((heard) => heard.tab === tab.name);
    const others = all.filter((heard) => heard.tab !== tab.name);
    if (others.length > 0) says('in another tab', one);
    if (own.length > 1) says('twice', one);
    if (own.length === 0 && failed === undefined) says('lost, and said to be done', one);
    if (isClick) {
      const steps = window.heard.filter((heard) => heard.id.startsWith(`${id} `) && !heard.id.endsWith('Moved'));
      const order = steps.map((heard) => `${heard.id.split(' ').at(-1)} ${heard.doc}`).join();
      const doc = op.doc % tab.docs.length;
      if (failed === undefined && order !== `mousePressed ${doc},mouseReleased ${doc}`) says(`as ${order}`, one);
    }
  }
  for (const { name, wasCut, early } of window.tabs) {
    if (early.length > 0) wrong.push(`before the stops in ${name}: ${early.join()}`);
    const heard = window.heard.filter(({ tab }) => tab === name);
    const mine = did.filter(({ tab, failed }) => tab.name === name && failed === undefined).map(({ id }) => id);
    const begun = heard.filter(({ id }) => / (keyDown|text|mousePressed)$/.test(id));
    const order = begun.map((one) => mine.indexOf(nameOf(one))).filter((at) => at >= 0);
    // What a busy page has when its connection is cut counts as done.
    if (!wasCut && order.some((at, i) => at < (order[i - 1] ?? 0)))
      wrong.push(`in another order in ${name}: ${order.join()}`);
    for (const [i, one] of heard.entries())
      if (i > 0 && isShift(one) && heard[i - 1]!.id.replace(/Down$/, 'Up') === heard[i + 1]?.id)
        wrong.push(`Shift after its letter in ${name}`);
    const shifts = heard.filter(isShift).length;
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
  { weight: 1, arbitrary: fc.record({ ...when, is: fc.constant('busy' as const), doc: fc.nat(2), takes }) },
  { weight: 2, arbitrary: fc.record({ ...when, is: fc.constant('cut' as const), takes }) },
);
/** Most faults need two or three at once. */
const happens: fc.Arbitrary<Happens[]> = fc
  .array(fc.record({ by: fc.nat(2), op: fc.nat(7), all: fc.array(event, { minLength: 1, maxLength: 4 }) }), {
    maxLength: 4,
  })
  .map((all) => all.flatMap(({ all, ...at }) => all.map((one) => ({ ...at, ...one }))));
/** Two of these make a question and its answer. */
const delays = fc.array(
  fc.oneof({ weight: 12, arbitrary: fc.nat(3) }, { weight: 2, arbitrary: fc.integer({ min: 5, max: 45 }) }),
  { minLength: 7, maxLength: 40 },
);

type Order = [Script[], Happens[], number[]];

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
  // A key that went out before the extension had its stops in the page: its connection was cut twice.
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
];

test('each key and each click is in its own tab, once and in order, and nothing waits without end', async (t) => {
  t.mock.method(performance, 'now', () => clock.now);
  if (EXAMPLE) return assert.deepEqual(wrongs(await play(...(JSON.parse(EXAMPLE) as Parameters<typeof play>))), []);
  await fc.assert(
    fc.asyncProperty(fc.array(script, { minLength: 2, maxLength: 3 }), happens, delays, async (scripts, all, some) => {
      assert.deepEqual(wrongs(await play(scripts, all, some)), []);
    }),
    { numRuns: Number(ORDERS), seed: Number(SEED), examples: RARE },
  );
});
