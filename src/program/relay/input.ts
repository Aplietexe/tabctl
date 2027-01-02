import { timePasses } from '../../page/time-passes.ts';
import type { Json, JsonObject } from '../../shared/channel.ts';
import type { TabEvent } from '../browser.ts';
import type { Channel } from '../channel.ts';
import { isObject } from '../messages.ts';
import { within } from '../within.ts';
import { Coming, type Step } from './coming.ts';
import type { Line } from './line.ts';
import { along, nowOf, passed, type Place, type Point, type Way, wayTo } from './over.ts';
import type { Child } from './worlds.ts';

/** Playwright types these without the Shift key, which no keyboard can do. The ones of the number pad need none. */
const SHIFTED = /^[A-Z~!@#$%^&*()_+{}|:"<>?]$/;
const SHIFT = 8;
const SHIFT_KEY = { key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16, location: 1 };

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

/** So long a move waits until those have it that the mouse comes to or leaves. One that is stuck is left behind. */
const PASSES_MS = 30;
/**
 * A page that went on is not asked again for so long. After each input browsers draw before they let time pass, so with a
 * question before each key a text would take a frame for each of its letters.
 */
const GOES_ON_MS = 100;
const DRAG_FRAME_MS = 300;
/** A page that takes longer to say whether a link is there gets its press without. It has to go on for that one too. */
const QUIET_MS = 3_000;

/** Enter goes down. */
const isEnter = (method: string, { type, key }: JsonObject): boolean =>
  method === 'Input.dispatchKeyEvent' && key === 'Enter' && typeof type === 'string' && /down/i.test(type);
/** A button of the mouse is down. */
const isHeld = ({ buttons }: JsonObject): boolean => typeof buttons === 'number' && buttons > 0;

/** A mouse is always on a whole pixel. Playwright aims at the middle, and this is still inside of what is a pixel wide. */
const onPixels = ({ x, y }: JsonObject): Point => ({ x: pixel(x), y: pixel(y) });
const pixel = (at: Json | undefined): number => (typeof at === 'number' ? Math.ceil(at - 0.5) : 0);
type Reply = JsonObject | undefined;

/**
 * What a page could tell from a person's input. The rest of the debugger's events is the same as with a real mouse and
 * keyboard (test/system/browser-side/unnoticed.test.ts). All goes out at once: the order of commands may not change.
 */
function asByHand(method: string, params: JsonObject, send: (params: JsonObject) => Promise<Reply>): Promise<Reply> {
  const { type, key, location, modifiers } = params;
  const held = typeof modifiers === 'number' ? modifiers : 0;
  const needsShift = typeof key === 'string' && SHIFTED.test(key) && location !== 3 && (held & SHIFT) === 0;
  if (method !== 'Input.dispatchKeyEvent' || !needsShift) return send(params);
  const shifted = { ...params, modifiers: held | SHIFT };
  const press = type !== 'keyUp' ? send({ ...SHIFT_KEY, type: 'rawKeyDown', modifiers: held | SHIFT }) : undefined;
  const sent = send(shifted);
  const shift = press ?? send({ ...SHIFT_KEY, type: 'keyUp', modifiers: held });
  return Promise.allSettled([sent, shift]).then(() => sent);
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
  /** Where a press lands, in the frame that gets it. */
  readonly lands?: Place;
}

/** Asked right before input goes out. If it says no, nothing does. */
type May = () => Promise<boolean>;
const always: May = async () => true;

interface Outside {
  readonly channel: Channel;
  report(event: TabEvent): void;
}

export class Input {
  readonly #outside: Outside;
  readonly #awake = new WeakSet<Line>();
  readonly #coming = new WeakMap<Line, Coming>();
  /** In which connection the extension last had its stops in the page. They go with it. */
  readonly #stopped = new WeakMap<Line, string>();
  /** Where the mouse is, and in which document it went there. */
  readonly #over = new WeakMap<Line, { readonly way: Way; readonly world: number | undefined }>();
  /** Where the button went down. Without `way` it is not known in which frame. */
  readonly #down = new WeakMap<Line, { readonly at: Point; readonly way: Way | undefined }>();
  /** An agent is pressing a link that opens a new tab. To be called when the page is through with the click. */
  readonly #quiet = new WeakMap<Line, () => void>();
  /** When a document last went on, by our world in it. Nothing is known of any of them once something prints. */
  #wentOn = new WeakMap<Line, { readonly world: number; readonly at: number }>();

  constructor(outside: Outside) {
    this.#outside = outside;
  }

  callOff(line: Line): void {
    this.#coming.get(line)?.callOff();
  }
  sent(line: Line): number {
    return this.#coming.get(line)?.sent ?? 0;
  }

  prints(): void {
    this.#wentOn = new WeakMap();
  }

  send(line: Line, child: Child, method: string, params: JsonObject, may: May = always): Promise<JsonObject> {
    const coming = this.#coming.get(line) ?? new Coming();
    this.#coming.set(line, coming);
    const check = line.owner === 'person' && !this.#awake.has(line);
    const ready = Promise.all([this.#hasStops(line), line.firstDrawing, check && this.#mustBeAwake(line)]);
    return coming.run(params, ready, (step) => this.#send(step, line, child, method, params, may));
  }

  /** The extension has its stops in the page (extension/stops.ts). What a page asks for before that opens a window. */
  async #hasStops(line: Line): Promise<void> {
    const { connection } = line;
    await this.#outside.channel.ask('ready', { tab: line.tab });
    this.#stopped.set(line, connection);
  }

  /**
   * Resolves when the page does not stand still. While a page prints, all others in its process stand still too, such as
   * one that it opened, and browsers throw their input away and report that all went well.
   */
  async #goesOn(line: Line): Promise<void> {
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
    if (!ends(params) && !step.isHeld) await this.#goesOn(line);
    const to = await this.#to(line, child, method, params);
    await this.#quiets(line, method, to);
    if (!(await may())) return {};
    const isStopped = (): boolean => line.connected && this.#stopped.get(line) === line.connection;
    const deliver = async (given: JsonObject, before: Promise<unknown>): Promise<Reply> => {
      const again = async (): Promise<boolean> => {
        step.refused();
        await before;
        do {
          step.mustBeWanted();
          await line.whenConnected(async () => {});
          await this.#hasStops(line);
          // The page can have changed while its tab was connected again.
          if (!(await may())) return false;
          step.mustBeWanted();
        } while (!isStopped());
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
    step.goes();
    to.keeps?.();
    if (params['type'] === 'mousePressed' || params['type'] === 'touchStart') line.presses();
    const passes = to.passes.map(({ child, x, y }) => line.cdp(method, { ...params, x, y }, child).catch(() => {}));
    // One after the other: a capital letter is two.
    let last: Promise<unknown> = step.through;
    const done = await asByHand(method, to.params, (given) => {
      const own = deliver(given, last);
      last = own.catch(() => {});
      return own;
    }).finally(() => {
      // By then the page has followed its link, if it does: when the button comes up, and when Enter goes down.
      if (params['type'] === 'mouseReleased' || isEnter(method, params)) this.#quiet.get(line)?.();
    });
    // What a page does when the mouse comes is there when a click comes right behind.
    if (passes.length > 0) await within(PASSES_MS, Promise.all(passes));
    return done ?? {};
  }

  async #to(line: Line, child: Child, method: string, params: JsonObject): Promise<To> {
    const { type } = params;
    const isMouse = method === 'Input.dispatchMouseEvent';
    if (!isMouse && method !== 'Input.dispatchDragEvent') return { child, params, passes: [] };
    const at = isMouse ? onPixels(params) : { x: Number(params['x']), y: Number(params['y']) };
    const alone: To = { child, params: { ...params, ...at }, passes: [] };
    if (!line.hasFramesIn(null)) return alone;
    const isUp = type === 'mouseReleased';
    if (isUp || (type === 'mouseMoved' && isHeld(params))) {
      const down = this.#down.get(line);
      const isOver = isUp ? (): void => void this.#down.delete(line) : undefined;
      const hasMoved = down?.at.x !== at.x || down.at.y !== at.y;
      // A click goes where its press went, and that the browser found alone.
      if (!down?.way || !hasMoved || down.way.length === 1) {
        // The browser can have brought it into another frame.
        const world = line.top?.world;
        const way = isUp && hasMoved ? await wayTo(line, at).catch(() => undefined) : undefined;
        const keeps = (): void => {
          isOver?.();
          if (way) this.#over.set(line, { way, world });
        };
        return { ...alone, keeps };
      }
      const now = await within(DRAG_FRAME_MS, nowOf(line, down.way));
      const { child: inner, x, y } = along(now ?? down.way, at);
      // Kept for the next one: that can come at a moment when the page takes too long to say it.
      const keeps = isOver ?? (now ? (): void => void this.#down.set(line, { ...down, way: now }) : undefined);
      return { child: inner, params: { ...params, x, y }, at, passes: [], ...(keeps && { keeps }) };
    }
    if (type !== 'mousePressed' && type !== 'mouseMoved') return alone;
    const world = line.top?.world;
    const way = await wayTo(line, at).catch(() => undefined);
    if (type === 'mousePressed')
      return {
        ...alone,
        keeps: () => this.#down.set(line, { at, way }),
        ...(way && { lands: along(way, at) }),
      };
    if (!way) return alone;
    const last = this.#over.get(line);
    const before: Way = last && last.world === world ? last.way : [way[0]];
    const passes = await passed(line, before, way);
    return { ...alone, passes, keeps: () => this.#over.set(line, { way, world }) };
  }

  /**
   * A link that opens a new tab would bring the browser to the front. Our world in the page follows it in another way, if it
   * knows that the next click is an agent's (src/page/own-world/quiet.ts).
   */
  async #quiets(line: Line, method: string, { child, params, lands }: To): Promise<void> {
    const isPress = params['type'] === 'mousePressed' && params['button'] === 'left';
    if (!isPress && !isEnter(method, params)) return;
    const at = lands ?? { child, x: Number(params['x']), y: Number(params['y']) };
    const contextId = line.partsWorld(at.child);
    if (contextId === undefined) return;
    const ask = async (expression: string): Promise<Json | undefined> => {
      const asked = line.cdp('Runtime.evaluate', { contextId, expression, returnByValue: true }, at.child);
      const reply = await within(
        QUIET_MS,
        asked.catch(() => undefined),
      );
      return isObject(reply?.['result']) ? reply['result']['value'] : undefined;
    };
    const isLink = await ask(`globalThis.tabctlLinkAt?.(${isPress ? `${at.x}, ${at.y}` : ''}) === true`);
    const lets = (is: boolean): Promise<boolean> =>
      this.#outside.channel.ask('letsOpen', { tab: line.tab, is }).catch(() => false);
    if (isLink !== true || !(await lets(true))) return;
    this.#quiet.set(line, () => {
      this.#quiet.delete(line);
      void ask('globalThis.tabctlArms?.(false)');
      void lets(false);
    });
    await ask('globalThis.tabctlArms?.(true)');
  }

  async enter(line: Line, may: May): Promise<void> {
    let isPressed = false;
    const down = { ...ENTER, type: 'keyDown', text: '\r', unmodifiedText: '\r' };
    await this.send(line, null, 'Input.dispatchKeyEvent', down, async () => (isPressed = await may()));
    if (isPressed) void this.send(line, null, 'Input.dispatchKeyEvent', { ...ENTER, type: 'keyUp' }).catch(() => {});
  }

  /** Chrome draws a tab that was asleep only once it was in front, and says nothing of the input that is lost there. */
  async #mustBeAwake(line: Line): Promise<void> {
    const tab = await this.#outside.channel.ask('api', { name: 'tabs.get', args: [line.tab] });
    if (isObject(tab) && tab['width'] === 0) {
      // Playwright would try again until its time is up, and not say why.
      this.#outside.report({ on: 'noInput', tab: line.tab });
      throw Error('asleep');
    }
    this.#awake.add(line);
  }
}
