// Mouse and keyboard. In Chrome each tab has its own keyboard. In Vivaldi all tabs of a window share one, so everything
// goes through one line there, and what an agent takes from the person's tab in front is given back at once.
import { keepClosed } from '../../page/closed.ts';
import { insert } from '../../page/insert.ts';
import { timePasses } from '../../page/time-passes.ts';
import type { Json, JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { NoInput, TabEvent } from '../browser.ts';
import type { Channel } from '../channel.ts';
import { isObject } from '../messages.ts';
import { within } from '../within.ts';
import { Coming, type Step } from './coming.ts';
import type { Drawn } from './drawn.ts';
import { Keyboard, KeyLost, OUTSIDE, type Turn } from './keyboard.ts';
import type { Line } from './line.ts';
import { along, nowOf, passed, type Place, type Point, type Way, wayTo } from './over.ts';
import type { Child } from './worlds.ts';

/** Playwright types these without the Shift key, which no keyboard can do. The ones of the number pad need none. */
const SHIFTED = /^[A-Z~!@#$%^&*()_+{}|:"<>?]$/;
const SHIFT = 8;
const SHIFT_KEY = { key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, location: 1 };

/** What can open the browser's menu, a list or a picker. */
const OPENERS = /^( |Enter|F4|F10|ContextMenu|Arrow(Up|Down))$/;
const opens = ({ type, key }: JsonObject): boolean =>
  type === 'mousePressed' || (typeof key === 'string' && type !== 'keyUp' && OPENERS.test(key));
/** It ends something that has begun in the page, and goes out right behind that. */
const ends = ({ type }: JsonObject): boolean =>
  typeof type === 'string' && /^(mouseReleased|keyUp|touchEnd|touchCancel)$/.test(type);

/** As Playwright sends it. On a Mac the browser is told also what the key does. */
const ENTER = {
  key: 'Enter',
  code: 'Enter',
  windowsVirtualKeyCode: 13,
  modifiers: 0,
  location: 0,
  autoRepeat: false,
  isKeypad: false,
  commands: process.platform === 'darwin' ? ['insertNewline:'] : [],
};

const KEYBOARD = /^Input\.(dispatchKeyEvent|insertText|imeSetComposition)$/;
/**
 * A page that is busy, or that a question stops, takes its input later. So does one whose button of the mouse is held
 * down. The others do not wait for it longer than this.
 */
const PATIENCE_MS = 1_000;
/** A page that is drawn takes a move in less. */
const MOVE_MS = 50;
/** So long a move waits until those have it that the mouse comes to or leaves. One that is stuck is left behind. */
const PASSES_MS = 30;
/**
 * A page that went on is not asked again for so long. After each input browsers draw before they let time pass, so with a
 * question before each key a text would take a frame for each of its letters.
 */
const GOES_ON_MS = 100;
/**
 * To look which frame the mouse is over. On a very busy computer it takes a second. Longer, and a frame with another one
 * in it is stuck. Then the browser finds the place alone.
 */
const LOOKS_MS = 3_000;
/** While a button is down: the longest click, and how long to look where the frame is now. A page that is busy moved nothing. */
const [CLICK_MS, MOVED_MS] = [100, 300];

/** A button of the mouse is down. */
const isHeld = ({ buttons }: JsonObject): boolean => typeof buttons === 'number' && buttons > 0;

/** A mouse is always on a whole pixel. Playwright aims at the middle, and this is still inside of what is a pixel wide. */
const onPixels = ({ x, y }: JsonObject): Point => ({ x: pixel(x), y: pixel(y) });
const pixel = (at: Json | undefined): number => (typeof at === 'number' ? Math.ceil(at - 0.5) : 0);
type Reply = JsonObject | undefined;

/**
 * What a page could tell from a person's input. The rest of the debugger's events is the same as with a real mouse and
 * keyboard (test/system/browser-side/unnoticed.test.ts). All goes out at once: the order of commands may not change.
 * `isShifted`: the page has that of Shift already.
 */
function asByHand(
  method: string,
  params: JsonObject,
  isShifted: boolean,
  send: (params: JsonObject) => Promise<Reply>,
): Promise<Reply> {
  const { type, key, location, modifiers } = params;
  const held = typeof modifiers === 'number' ? modifiers : 0;
  const needsShift = typeof key === 'string' && SHIFTED.test(key) && location !== 3 && (held & SHIFT) === 0;
  if (method !== 'Input.dispatchKeyEvent' || !needsShift) return send(params);
  const down = type !== 'keyUp';
  if (isShifted) return send({ ...params, modifiers: held | SHIFT });
  if (down) void send({ ...SHIFT_KEY, type: 'rawKeyDown', modifiers: held | SHIFT }).catch(() => {});
  const sent = send({ ...params, modifiers: held | SHIFT });
  if (!down) void send({ ...SHIFT_KEY, type: 'keyUp', modifiers: held }).catch(() => {});
  return sent;
}

/** Who gets it. */
interface To {
  readonly child: Child;
  readonly params: JsonObject;
  /** The same place in the page. */
  readonly at?: Point;
  /** Who hears besides that the mouse comes or goes. */
  readonly passes: readonly Place[];
  /** Where the mouse is from when it goes out. */
  readonly keeps?: () => void;
}

/** Asked right before input goes out. If it says no, nothing does. */
type May = () => Promise<boolean>;
const always: May = async () => true;
/**
 * A page that is busy takes long to say it. Others have their turn then, and an Enter would be theirs too. So it is asked
 * again in the next turn. Not for ever.
 */
const inTurn =
  (turn: Turn, may: (tries: number) => Promise<boolean>): May =>
  async () => {
    for (let tries = 0; tries < 8; tries++) {
      await turn.again();
      if (!(await may(tries))) return false;
      if (!turn.isOver) return true;
    }
    throw new KeyLost();
  };

/** A click waits so long for each frame of another site. Nothing opens in one that is stuck. */
const FRAME_MS = 500;

interface Outside {
  readonly vivaldi: boolean;
  readonly channel: Channel;
  isConnected(tab: TabId): boolean;
  lines(): Iterable<Line>;
  readonly drawn: Drawn;
  report(event: TabEvent): void;
}

export class Input {
  readonly #outside: Outside;
  #queue: Promise<unknown> = Promise.resolve();
  readonly #keyboard: Keyboard;
  readonly #awake = new WeakSet<Line>();
  readonly #pressed = new Map<Line, { readonly letGo: () => void; readonly over: Promise<void> }>();
  readonly #coming = new WeakMap<Line, Coming>();
  /** In which connection the extension last had its stops in the page. They go with it. */
  readonly #stopped = new WeakMap<Line, string>();
  readonly #held = new Set<Promise<unknown>>();
  /** Where the mouse is, and in which document it went there. */
  readonly #over = new WeakMap<Line, { readonly way: Way; readonly world: number | undefined }>();
  /** Where the button went down. Without `way` it is not known in which frame. */
  readonly #down = new WeakMap<Line, { readonly at: Point; readonly way: Way | undefined; readonly when: number }>();
  /** When a document last went on, by our world in it. Nothing is known of any of them once something prints. */
  #wentOn = new WeakMap<Line, { readonly world: number; readonly at: number }>();

  constructor(outside: Outside) {
    this.#outside = outside;
    this.#keyboard = new Keyboard(outside.channel, () => outside.lines());
  }

  callOff(line: Line): void {
    this.#coming.get(line)?.callOff();
  }
  sent(line: Line): number {
    return this.#coming.get(line)?.sent ?? 0;
  }

  /**
   * A page stands in the browser's print window until then. In Vivaldi that takes the input of all tabs in some cases: the
   * window of one that was opened a moment ago can lie over all of them, and what they are given is thrown away.
   * Undefined: it lies over its own tab only.
   */
  prints(until: Promise<unknown> | undefined): void {
    this.#wentOn = new WeakMap();
    if (!this.#outside.vivaldi || !until) return;
    const over: Promise<unknown> = until.catch(() => {}).then(() => this.#held.delete(over));
    this.#held.add(over);
  }

  send(line: Line, child: Child, method: string, params: JsonObject, may: May = always): Promise<JsonObject> {
    const coming = this.#coming.get(line) ?? new Coming();
    this.#coming.set(line, coming);
    // Side by side for all tabs, and before one takes its turn: in a new page it can take a while.
    return coming.run(
      params,
      this.#takesInput(line, params),
      (step) => this.#send(step, line, child, method, params, may),
      this.#outside.vivaldi && line.owner === 'agents' && KEYBOARD.test(method),
    );
  }

  /** The extension has its stops in the page (extension/stops.ts). What a page asks for before that opens a window. */
  async #hasStops(line: Line): Promise<void> {
    const { connection } = line;
    await this.#outside.channel.ask('ready', { tab: line.tab });
    this.#stopped.set(line, connection);
  }

  /**
   * Before input has its turn, it waits here for the stops, and until the page has begun to draw: until then browsers
   * throw presses and keys away and report that all went well.
   */
  async #takesInput(line: Line, params: JsonObject): Promise<void> {
    const check = !this.#outside.vivaldi && line.owner === 'person' && !this.#awake.has(line);
    await Promise.all([this.#hasStops(line), line.firstDrawing, check && this.#mustBeAwake(line)]);
    if (this.#outside.vivaldi && !ends(params)) await this.#outside.drawn.forInput(line);
    if (this.#outside.vivaldi && !ends(params)) await this.#goesOn(line);
  }

  /**
   * Resolves when the page does not stand still. While a page prints, all others in its process stand still too, such as
   * one that it opened, and browsers throw their input away and report that all went well.
   */
  async #goesOn(line: Line): Promise<void> {
    while (this.#held.size > 0) await Promise.all(this.#held);
    const contextId = line.top?.world;
    if (contextId === undefined) return;
    const last = this.#wentOn.get(line);
    if (last?.world === contextId && performance.now() - last.at < GOES_ON_MS) return;
    const all = this.#wentOn;
    const expression = `(${String(timePasses)})()`;
    // It fails when another page comes.
    await line.cdp('Runtime.evaluate', { contextId, expression, awaitPromise: true }).catch(() => {});
    // not into the new ones if something has begun to print meanwhile
    all.set(line, { world: contextId, at: performance.now() });
  }

  async #send(step: Step, line: Line, child: Child, method: string, params: JsonObject, may: May): Promise<JsonObject> {
    const isKey = KEYBOARD.test(method);
    const goes = async (to: To, turn?: Turn, isShifted = false): Promise<Reply> => {
      // The page can have become another one while its tab was connected again.
      const mayStill = async (): Promise<boolean> => {
        if (!(await may())) return false;
        step.mustBeWanted();
        return true;
      };
      // Another tab can have the keyboard by now.
      const takes = async (): Promise<boolean> => {
        step.mustBeWanted();
        if (isKey) {
          this.#keyboard.went(undefined);
          if (line.owner === 'agents') {
            await this.#keyboard.prepare(line);
            step.mustBeWanted();
            await this.#keyboard.deafen(line);
          } else void this.#keyboard.take(line);
        }
        return mayStill();
      };
      const goesAgain = async (): Promise<boolean> => {
        if (!turn) return mayStill();
        if (!(await inTurn(turn, takes)())) return false;
        if (params['type'] === 'mousePressed') this.#keyboard.went(line.owner === 'agents' ? line : undefined);
        return true;
      };
      const isStopped = (): boolean => line.connected && this.#stopped.get(line) === line.connection;
      const deliver = async (given: JsonObject, before: Promise<unknown>): Promise<Reply> => {
        const again = async (): Promise<boolean> => {
          step.refused();
          await before;
          do {
            step.mustBeWanted();
            await line.whenConnected(async () => {});
            await this.#hasStops(line);
            if (!(await goesAgain())) return false;
          } while (!isStopped());
          if (step.waitForReply) step.goes();
          return true;
        };
        if ((step.isBehind() || !isStopped()) && !(await again())) return undefined;
        try {
          return await line.once(method, given, to.child, again);
        } catch (error) {
          if (to.child === child || to.child === null || line.isFrame(to.child)) throw error;
          // The frame went away before it got this.
          return line.once(method, { ...given, ...to.at }, child, again);
        }
      };
      to.keeps?.();
      if (!step.waitForReply) step.goes();
      if (params['type'] === 'mousePressed' || params['type'] === 'touchStart') line.presses();
      const passes = to.passes.map(({ child, x, y }) => line.cdp(method, { ...params, x, y }, child).catch(() => {}));
      // One after the other: a capital letter is two.
      let last: Promise<unknown> = step.through;
      const done = await asByHand(method, to.params, isShifted, (given) => {
        if (step.waitForReply) step.goes();
        const own = deliver(given, last);
        last = own.catch(() => {});
        return own;
      });
      // What a page does when the mouse comes is there when a click comes right behind.
      if (passes.length > 0) await within(PASSES_MS, Promise.all(passes));
      return done;
    };
    const isBegun = ends(params) || step.isHeld();
    if (!this.#outside.vivaldi) {
      await step.before;
      if (!isBegun) await this.#goesOn(line);
      const to = await this.#to(line, child, method, params);
      return (await may()) ? ((await goes(to)) ?? {}) : {};
    }
    const mouse = method === 'Input.dispatchMouseEvent' ? params['type'] : undefined;
    return this.#whole(line, mouse, async (turn) => {
      await step.before;
      // Another tab can have printed since it was asked before.
      if (!isBegun) await this.#goesOn(line);
      step.mustBeWanted();
      if (mouse === 'mouseWheel') await this.#outside.drawn.forWheel(line);
      if (opens(params)) await line.inEveryFrame(`(${String(keepClosed)})()`, FRAME_MS);
      // Last: a slow frame is waited for above. The page can have changed by then, and others can have had their turn.
      let to: To = { child, params, passes: [] };
      const mayNow = inTurn(turn, async (tries) => {
        // On a very busy computer that takes all of its turn each time.
        if (tries < 2) to = await this.#to(line, child, method, params);
        return may();
      });
      const act = (isShifted?: boolean): Promise<Reply> => goes(to, turn, isShifted);
      const send = async (): Promise<JsonObject> => (await act()) ?? {};
      if (mouse === 'mouseMoved') return (await mayNow()) ? this.#move(line, to, params, send) : {};
      return line.owner === 'agents'
        ? this.#inAgentsTab(step, line, method, params, turn, isKey ? may : mayNow, act)
        : this.#inPersonsTab(line, child, method, params, mayNow, send, () => step.goes());
    });
  }

  async #to(line: Line, child: Child, method: string, params: JsonObject): Promise<To> {
    const { type } = params;
    const isMouse = method === 'Input.dispatchMouseEvent';
    if (!isMouse && method !== 'Input.dispatchDragEvent') return { child, params, passes: [] };
    const at = isMouse ? onPixels(params) : { x: Number(params['x']), y: Number(params['y']) };
    const alone: To = { child, params: { ...params, ...at }, passes: [] };
    if (!line.hasFramesIn(null)) return alone;
    const { vivaldi } = this.#outside;
    const directly = (way: Way): To => {
      const { child: inner, x, y } = along(way, at);
      return { child: inner, params: { ...params, x, y }, at, passes: [] };
    };
    const isUp = type === 'mouseReleased';
    if (isUp || (type === 'mouseMoved' && isHeld(params))) {
      const down = this.#down.get(line);
      const isOver = isUp ? (): void => void this.#down.delete(line) : undefined;
      const hasMoved = down?.at.x !== at.x || down.at.y !== at.y;
      // A click goes where its press went, and that the browser found alone.
      const isAlone = !down?.way || (!vivaldi && !hasMoved) || down.way.length === 1;
      if (isAlone) {
        // The browser can have brought it into another frame.
        const world = line.top?.world;
        const way = isUp && hasMoved ? await within(LOOKS_MS, wayTo(line, at)) : undefined;
        const keeps = (): void => {
          isOver?.();
          if (way) this.#over.set(line, { way, world });
        };
        return { ...alone, keeps };
      }
      // The release of a click goes out right behind its press. Later the page can have moved the frame.
      const isClick = !hasMoved && performance.now() - down.when < CLICK_MS;
      const now = !isClick && (await within(MOVED_MS, nowOf(line, down.way)));
      // Kept for the next one: that can come at a moment when the page takes too long to say it.
      const keeps = isOver ?? (now ? (): void => void this.#down.set(line, { ...down, way: now }) : undefined);
      return { ...directly(now || down.way), ...(keeps && { keeps }) };
    }
    // Of a frame that cannot scroll the page around it takes the wheel, and only the browser gives it to both.
    if (type === 'mouseWheel' || (type !== 'mousePressed' && type !== 'mouseMoved' && !vivaldi)) return alone;
    const world = line.top?.world;
    const way = await within(LOOKS_MS, wayTo(line, at));
    const to = way && vivaldi ? directly(way) : alone;
    if (type === 'mousePressed')
      return { ...to, keeps: () => this.#down.set(line, { at, way, when: performance.now() }) };
    if (type !== 'mouseMoved' || !way) return to;
    const last = this.#over.get(line);
    const before: Way = last && last.world === world ? last.way : [way[0]];
    const passes = (await within(LOOKS_MS, passed(line, before, way))) ?? [];
    return { ...to, passes, keeps: () => this.#over.set(line, { way, world }) };
  }

  /** Ends when the page has it. `may`: asked in the same turn, because the input of other tabs can take seconds. */
  async enter(line: Line, may: May): Promise<void> {
    let isPressed = false;
    const down = { ...ENTER, type: 'keyDown', text: '\r', unmodifiedText: '\r' };
    await this.send(line, null, 'Input.dispatchKeyEvent', down, async () => (isPressed = await may()));
    if (isPressed) void this.send(line, null, 'Input.dispatchKeyEvent', { ...ENTER, type: 'keyUp' }).catch(() => {});
  }

  /**
   * A click is one thing: between its press and its release comes no input of other tabs, and the release goes out right
   * behind the press. The page can move meanwhile, and then the click goes to what is there by then, or nowhere: with
   * twelve scripts at once, or when Vivaldi opens its list of downloads beside the pages.
   */
  #whole<T>(line: Line, mouse: Json | undefined, run: (turn: Turn) => Promise<T>): Promise<T> {
    const pressed = this.#pressed.get(line);
    if (pressed) {
      const turn = this.#turn(() => work);
      void pressed.over.then(() => (turn.isOver = true));
      const work: Promise<T> = run(turn);
      if (mouse === 'mouseReleased') work.then(pressed.letGo, pressed.letGo);
      return work;
    }
    if (mouse !== 'mousePressed') return this.#inTurn(run);
    const { promise: over, resolve } = Promise.withResolvers<void>();
    const letGo = (): void => {
      this.#pressed.delete(line);
      resolve();
    };
    this.#pressed.set(line, { letGo, over });
    const work = this.#inTurn(run, async () => {
      await within(PATIENCE_MS, over);
      letGo();
    });
    work.catch(letGo);
    return work;
  }

  /** Chrome draws a tab that was asleep only once it was in front, and says nothing of the input that is lost there. */
  async #mustBeAwake(line: Line): Promise<void> {
    const tab = await this.#outside.channel.ask('api', { name: 'tabs.get', args: [line.tab] });
    if (isObject(tab) && tab['width'] === 0) throw this.#not(line.tab, 'asleep');
    this.#awake.add(line);
  }

  /** Playwright would try again until its time is up, and not say why. */
  #not(tab: TabId, why: NoInput): Error {
    this.#outside.report({ on: 'noInput', tab, why });
    return new Error(why);
  }

  /**
   * A page that Vivaldi does not draw keeps a move until something else happens, and says so only then: after a second,
   * or never. A button that is let go outside of the page is enough, and the page hears nothing of that unless one of its
   * own is held.
   */
  async #move(line: Line, to: To, params: JsonObject, act: () => Promise<JsonObject>): Promise<JsonObject> {
    const letGo = { type: 'mouseReleased', ...OUTSIDE };
    const timer = setTimeout(() => {
      if (!isHeld(params))
        for (const { child } of [to, ...to.passes])
          void line.cdp('Input.dispatchMouseEvent', letGo, child).catch(() => {});
      void this.#outside.drawn.wake(line).catch(() => {});
    }, MOVE_MS);
    try {
      return await act();
    } finally {
      clearTimeout(timer);
    }
  }

  #inTurn<T>(run: (turn: Turn) => Promise<T>, after?: () => Promise<void>): Promise<T> {
    const turn = this.#turn(() => work);
    const work = this.#queue.then(() => run(turn));
    this.#queue = this.#queue
      .then(() => within(PATIENCE_MS, work))
      .then(after)
      .then(() => void (turn.isOver = true));
    return work;
  }
  #turn(work: () => Promise<unknown>): { isOver: boolean } & Turn {
    const turn = {
      isOver: false,
      again: async (): Promise<void> => {
        if (!turn.isOver) return;
        const begins = this.#queue.then(() => void (turn.isOver = false));
        this.#queue = begins.then(() => within(PATIENCE_MS, work())).then(() => void (turn.isOver = true));
        await begins;
      },
    };
    return turn;
  }

  /** A text of nothing only takes the marks off what was written before it. */
  notAfter(line: Line, method: string, { text }: JsonObject): number | undefined {
    const isTyped =
      KEYBOARD.test(method) && line.owner === 'agents' && (method === 'Input.dispatchKeyEvent' || text !== '');
    return isTyped ? this.#keyboard.notAfter(line) : undefined;
  }

  async #inAgentsTab(
    step: Step,
    line: Line,
    method: string,
    { type = null, text = null, key = null }: JsonObject,
    turn: Turn,
    may: May,
    act: (isShifted?: boolean) => Promise<Reply>,
  ): Promise<JsonObject> {
    if (KEYBOARD.test(method)) {
      const kind = key === 'Shift' ? 'shift' : 'key';
      const what = method === 'Input.dispatchKeyEvent' ? kind : text === '' ? 'nothing' : 'text';
      return this.#keyboard.type(line, what, turn, step, may, act).catch((error: unknown) => {
        if (!(error instanceof KeyLost)) throw error;
        // What the key does it did when it went down.
        if (type === 'keyUp') return {};
        this.#outside.report({ on: 'keyLost', tab: line.tab });
        throw error;
      });
    }
    if (!(await may())) return {};
    if (type === 'mousePressed') this.#keyboard.went(line);
    // A mouse that turns its wheel or lets go leaves the keyboard where it is. Of a touch it is not known.
    else if (type !== 'mouseWheel' && type !== 'mouseReleased') this.#keyboard.went(undefined);
    return (await act()) ?? {};
  }

  async #inPersonsTab(
    line: Line,
    child: Child,
    method: string,
    params: JsonObject,
    may: May,
    goes: () => Promise<JsonObject>,
    isGoing: () => void,
  ): Promise<JsonObject> {
    // only a press takes the keyboard
    if (method === 'Input.dispatchMouseEvent' && params['type'] !== 'mousePressed') return (await may()) ? goes() : {};
    if (method === 'Input.insertText' && (await this.#insert(line, child, params, isGoing))) return {};
    this.#keyboard.went(undefined);
    return this.#lend(line.tab, may, () => {
      if (KEYBOARD.test(method)) void this.#keyboard.take(line);
      return goes();
    });
  }

  async #insert(line: Line, child: Child, { text = '' }: JsonObject, isGoing: () => void): Promise<boolean> {
    const contextId = line.ownWorld(child);
    if (contextId === undefined) return false;
    const expression = `(${String(insert)})(${JSON.stringify(text)})`;
    isGoing();
    const { result } = await line.cdp('Runtime.evaluate', { contextId, expression, returnByValue: true }, child);
    return typeof result === 'object' && result !== null && 'value' in result && result.value === true;
  }

  /**
   * The keyboard is with the tab in front, where the person types. That one is connected first. Then all goes out at once,
   * also what gives the keyboard back: it is away only as long as the browser itself takes. Waiting for each reply, a
   * person typing 40 keys a second lost one with every other click, and so one with every hundredth.
   */
  async #lend(to: TabId, may: May, act: () => Promise<JsonObject>): Promise<JsonObject> {
    const { channel } = this.#outside;
    const all = await channel.ask('tabs', {});
    const here = all.find(({ id }) => id === to);
    const front = all.find(({ active, windowId }) => active && windowId === here?.windowId);
    if (!front || front.id === to) return (await may()) ? act() : {};
    const only = !this.#outside.isConnected(front.id);
    try {
      if (only) await channel.ask('attach', { tab: front.id, agents: false, light: true });
    } catch {
      throw this.#not(to, 'no way back');
    }
    try {
      if (!(await may())) return {};
      const acting = act();
      const back = this.#keyboard.press(front.id);
      await Promise.allSettled([acting, back]);
      return await acting;
    } finally {
      // Again, for a page that took it only after that. Otherwise this does nothing.
      await this.#keyboard.press(front.id).catch(() => {});
      if (only && !this.#outside.isConnected(front.id)) await channel.ask('detach', { tab: front.id }).catch(() => {});
    }
  }
}
