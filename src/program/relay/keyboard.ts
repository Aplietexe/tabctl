// Vivaldi's keyboard. All tabs of a window share one, so it has to be brought to the tab that is typed in, and on a busy
// computer Vivaldi now and then gives it back to another one before the text comes. Then the text of one agent was in the
// page of another. So each document counts what it hears (src/page/own-world/keys.ts): what did not come is typed again,
// and the pages that had the keyboard before hear nothing meanwhile.
import { setTimeout as sleep } from 'node:timers/promises';
import type { Heard } from '../../page/own-world/keys.ts';
import type { Json, JsonObject } from '../../shared/channel.ts';
import type { TabId } from '../../shared/names.ts';
import type { World } from '../browser.ts';
import type { Channel } from '../channel.ts';
import { isObject, objectIn } from '../messages.ts';
import { within } from '../within.ts';
import type { Step } from './coming.ts';
import type { Line } from './line.ts';

/** For the keyboard to come to a tab. Less than that, or another tab would have it by the time the key goes out. */
const KEYBOARD_MS = 300;
/** A page that is asked what it has heard answers in a few ms, and on a busy computer in some hundred. */
const ANSWERS_MS = 3_000;
/**
 * The same once a key is out. After this it is not known whether the key came, and it does not go out again: it would be
 * there twice. Longer, because the script is told then that all went well.
 */
const ANSWERS_AFTER_MS = 10_000;
/**
 * Before a key goes out a page is asked again until it has said nothing for so long: without its answer nobody would
 * notice if the key went elsewhere. Then it goes out all the same, and a page that is stuck takes it once it can. Also
 * when each answer came too late for a while.
 */
const [SILENT_AT_MOST_MS, TOO_LATE_AT_MOST_MS] = [6_000, 8_000];
/** When other tabs had their turn while it was busy. In its next turn there has to be time left for the key. */
const [ANSWERS_AGAIN_MS, FRAMES] = [500, 10];
/** The next key of a text comes a few ms after the one before. Later, the page can have changed meanwhile. */
const KNOWN_MS = 50;
/**
 * For another tab to say that it is deaf. One that was busy takes keys before it takes what it is told, although that was
 * there first: the text of one agent was then in the page of another. One that says nothing for so long is stuck, and
 * holds up nobody again until it answers. Where the way to the frame that has the focus is long, all of it takes longer.
 */
const SILENT_MS = 3_000;
/** Short, because the person can go to such a page and type there. */
const DEAF_MS = 2_000;
/** From the extension to the page, and for the page to end being deaf. */
const ARRIVES_MS = 300;
/**
 * Said again before each whole text, because another document can have the focus there by now. Not before each key: where
 * six agents type at once, one key then took 170 ms and not 65. The first is for the keys of a text that goes on.
 */
const [SAID_ON_MS, SAID_MS] = [1_000, 200];
/**
 * Before each try. Right after a tab was moved, another one can keep the keyboard for 0.4 s (relay/drawn.ts). Where
 * somebody takes it away all the time, each try fails in one case of three.
 */
const WAITS_MS = [0, 0, 0, 0, 20, 20, 60, 60, 200, 200, 600, 600, 600, 600];
export const OUTSIDE = { x: -50, y: -50, button: 'none', clickCount: 0 };

/** A document, and what it has heard. */
interface In {
  /** The page that it was asked in. */
  readonly page: number;
  readonly at: World;
  readonly heard: Heard;
  /** How often the focus went to or from each document on the way there. */
  readonly moved: string;
  readonly when: number;
  /** What else the script had done in the tab by then. It can have moved the focus since. */
  readonly commands: number;
}

/** What was told to a tab that must hear nothing. When it shall hear again, it gets a new one. */
interface Deaf {
  /** The page that was in it then, and when that was. */
  page: string;
  since: number;
  /** Each document that had the focus, or a frame in it had. */
  readonly told: Map<string, Told>;
  /** Ends when the last of them has it, or says nothing. */
  isTold: Promise<unknown>;
}
interface Told {
  readonly at: World;
  readonly connection: string;
  /** Undefined until it answers. */
  when: number | undefined;
}

/** The time in which only one piece of input goes out. It ends after a while, or a page that is busy would stop all tabs. */
export interface Turn {
  readonly isOver: boolean;
  /** Resolves when it is this one's again. At once if it still is. */
  again(): Promise<void>;
}

export class KeyLost extends Error {}

export class Keyboard {
  readonly #channel: Channel;
  readonly #lines: () => Iterable<Line>;
  #has: Line | undefined;
  #heard: In | undefined;
  readonly #deaf = new WeakMap<Line, Deaf>();
  /** Since when each question waits for its answer. */
  readonly #asked = new WeakMap<Line, Set<{ readonly since: number }>>();

  constructor(channel: Channel, lines: () => Iterable<Line>) {
    this.#channel = channel;
    this.#lines = lines;
  }

  went(to: Line | undefined): void {
    this.#heard = undefined;
    this.#has = to;
    // The press that brings it there makes that document hear, also one that has not answered yet.
    const deaf = to && this.#deaf.get(to);
    if (!deaf) return;
    deaf.since = 0;
    for (const told of deaf.told.values()) told.when ??= Date.now();
  }

  /**
   * Moves it to this tab. A press with no button outside of the page does that and nothing else: with the left button it
   * can hit the edge of the page.
   */
  async press(tab: TabId): Promise<void> {
    await Promise.all(
      ['mousePressed', 'mouseReleased'].map((type) =>
        this.#channel.ask('cdp', { tab, method: 'Input.dispatchMouseEvent', params: { type, ...OUTSIDE } }),
      ),
    );
  }

  take(line: Line): Promise<void> {
    this.went(line.owner === 'agents' ? line : undefined);
    return this.press(line.tab).catch(() => {
      // Its connection was cut, and the keyboard never came.
      if (this.#has === line) this.went(undefined);
    });
  }

  /** It comes to this tab, whose documents hear again. */
  async prepare(line: Line): Promise<void> {
    // A key that goes out right behind this is lost in a page that has only just begun to draw. A page that is busy
    // does not answer, and there the key goes out before it is another tab's turn.
    const taken = this.#has !== line && within(KEYBOARD_MS, this.take(line));
    await Promise.all([taken, this.#hearsAll(line)]);
  }

  /**
   * `may`: whether it is still wanted. That can take long. `act` sends it. `isShifted`: the page has heard the Shift that
   * goes out with it, and not the rest. Of an empty text the page hears nothing. Fails if another tab had the keyboard each
   * time.
   */
  async type(
    line: Line,
    what: 'key' | 'shift' | 'text' | 'nothing',
    turn: Turn,
    step: Step,
    may: () => Promise<boolean>,
    act: (isShifted: boolean) => Promise<JsonObject | undefined>,
  ): Promise<JsonObject> {
    const isText = what === 'text';
    if (what === 'nothing') {
      await turn.again();
      step.mustBeWanted();
      await this.take(line);
      return (await may()) ? ((await act(false)) ?? {}) : {};
    }
    // The page heard nothing of what it was told or asked then.
    let connection = '';
    const isCut = (): boolean => !line.connected || line.connection !== connection;
    // It waited so long that others had their turn, and now the keyboard is with one of them.
    const isLate = (): boolean => turn.isOver || this.#has !== line || isCut();
    const kind = what === 'shift' ? 'shift' : 'rest';
    let isShifted = false;
    let patience = ANSWERS_MS;
    let blind = performance.now() + TOO_LATE_AT_MOST_MS;
    for (let tried = 0; tried < WAITS_MS.length; tried++) {
      if (WAITS_MS[tried]) await sleep(WAITS_MS[tried]);
      await turn.again();
      step.mustBeWanted();
      if (!line.connected) {
        await line.whenConnected(async () => {});
        // Others can have had their turn meanwhile, and now it is they who must hear.
        await turn.again();
        step.mustBeWanted();
      }
      ({ connection } = line);
      const known = isText ? undefined : this.#knownOf(line);
      const again = known ? SAID_ON_MS : SAID_MS;
      const isReady = Promise.all([this.prepare(line), this.deafen(line, turn, isText ? 0 : again)]);
      // Also when it is gone meanwhile. Only one that says nothing is asked again.
      let answer: { readonly said: In | undefined } | undefined = known && { said: known };
      const learn = async (): Promise<void> => {
        const said = await this.#hears(line, `0, ${isText}`).catch(() => undefined);
        answer = { said };
      };
      if (!known) await within(patience, learn());
      await isReady;
      step.mustBeWanted();
      // Its own page can take long to answer, and another tab can have come or been connected again meanwhile.
      if (!isLate()) await this.deafen(line, turn, again);
      const now = performance.now();
      if (answer) blind = now + TOO_LATE_AT_MOST_MS;
      const isSilent = !answer && now < Math.min(blind, this.#silentSince(line) + SILENT_AT_MOST_MS);
      if (isSilent) tried--;
      else if (!isLate() && !(await may())) return {};
      if (isSilent || isLate()) {
        patience = ANSWERS_AGAIN_MS;
        continue;
      }
      const before = answer?.said;
      const given = await act(isShifted).catch((error: unknown) => {
        if (!(error instanceof Error && error.message === 'tooLate')) throw error;
        step.refused();
        step.mustBeWanted();
        return null;
      });
      if (given === undefined) return {};
      const after = before && (await this.#heardSince(line, isText));
      const isMine = this.#has === line;
      if (isMine) this.#heard = after || undefined;
      // If the focus went to another document, that one can have heard it, also when the focus is back by now.
      const isKnown = after && before && isSame(after.at, before.at) && after.moved === before.moved;
      if (given && (!isKnown || after.heard[kind] !== before.heard[kind])) return given;
      isShifted ||= Boolean(isKnown && after.heard.shift !== before.heard.shift);
      if (isMine) this.went(undefined);
    }
    throw new KeyLost();
  }

  /** Asked again if the connection is cut meanwhile, as often as that happens. */
  async #heardSince(line: Line, isText: boolean): Promise<In | undefined> {
    for (;;) {
      const { connection } = line;
      const asks = line.asks().then(() => undefined);
      const heard = await within(ANSWERS_AFTER_MS, Promise.race([this.#hears(line, `undefined, ${isText}`), asks]));
      if (heard || (line.connected && line.connection === connection)) return heard;
      // A key can also close its window.
      const isBack = await line.whenConnected(async () => true).catch(() => false);
      if (!isBack) return undefined;
    }
  }

  #knownOf(line: Line): In | undefined {
    const known = this.#heard;
    const isSamePage = known && known.page === line.first?.world && known.commands === line.commands;
    const isNow = this.#has === line && isSamePage && performance.now() - known.when < KNOWN_MS;
    return isNow ? known : undefined;
  }

  /** All that were told to be deaf, also where the focus is not now: the page can bring it back there at any time. */
  async #hearsAll(line: Line): Promise<void> {
    const told = [...(this.#deaf.get(line)?.told.values() ?? [])];
    this.#deaf.delete(line);
    await Promise.all(
      told.map(async ({ at, connection, when = Date.now() }) => {
        const isTold = await within(
          KEYBOARD_MS,
          this.#ask(line, at, '0').then(() => true),
        );
        // It hears again by itself. A frame cannot be told over a new connection.
        if (!isTold && (!line.connected || connection !== line.connection))
          await sleep(Math.max(0, when + DEAF_MS - Date.now()));
      }),
    );
  }

  /**
   * The document that hears the keys, and what it has heard. Undefined if that is not known, also when it is gone
   * meanwhile. One that is deaf and does not answer hears again by itself before anybody gives up on it.
   */
  async #hears(line: Line, given: string): Promise<In | undefined> {
    const { first, commands } = line;
    const moved: number[] = [];
    const last = await toFocus(line, async (at) => {
      const said = await this.#ask(line, at, given);
      // A frame of another site hears the same when Vivaldi takes the keyboard away.
      if (isObject(said) && at.session === first?.session) moved.push(Number(said['moved']));
      return said;
    });
    if (!last || !isObject(last.said)) return undefined;
    const heard = last.said as unknown as Heard;
    return { page: first?.world ?? 0, at: last.at, heard, moved: moved.join(), when: performance.now(), commands };
  }

  /**
   * Every other tab of the agents, also one that nobody has clicked yet: its page can have put the focus into a field.
   * `again`: not those that were told so less than this ago. Ends when all have it, or say nothing, also where that was
   * begun before.
   */
  async deafen(but: Line, turn: Turn, again = 0): Promise<void> {
    let others = this.#others(but);
    while (others.length && !turn.isOver) {
      const now = Date.now();
      const all: Promise<unknown>[] = [];
      for (const { line, page } of others) {
        const deaf: Deaf = this.#deaf.get(line) ?? { page, since: 0, told: new Map(), isTold: Promise.resolve() };
        if (deaf.page !== page || now - deaf.since >= again) {
          this.#deaf.set(line, Object.assign(deaf, { page, since: now }));
          for (const [name, { when }] of deaf.told) if (when && when + DEAF_MS < now) deaf.told.delete(name);
          // It stops at a document that has not answered the one before, which goes on from there.
          deaf.isTold = Promise.all([deaf.isTold, this.#tell(line, deaf)]);
        }
        all.push(deaf.isTold);
      }
      await Promise.all(all);
      others = this.#others(but).filter(({ line, page }) => this.#deaf.get(line)?.page !== page);
    }
  }

  /** Until when all that could be told are deaf for sure. Each heard of it later than it was told. */
  notAfter(but: Line): number | undefined {
    const since = this.#others(but).flatMap(({ line }) => this.#deaf.get(line)?.since || []);
    return since.length ? Math.min(...since) + DEAF_MS - ARRIVES_MS : undefined;
  }

  #others(but: Line): { readonly line: Line; readonly page: string }[] {
    return [...this.#lines()].flatMap((line) => {
      const world = line.first?.world;
      // One that is let go hears no keys (own-world/keys.ts).
      if (line === but || line.owner !== 'agents' || !line.connected || !world) return [];
      return [{ line, page: `${line.connection}:${world}` }];
    });
  }

  #tell(line: Line, deaf: Deaf): Promise<void> {
    let last = performance.now();
    const isDeaf = toFocus(line, async (at) => {
      last = performance.now();
      const name = `${at.session} ${at.world}`;
      const before = deaf.told.get(name);
      if (this.#deaf.get(line) !== deaf) return null;
      if (before && before.when === undefined) {
        // By the time its answer comes it can hear again.
        deaf.since = 0;
        return null;
      }
      const told: Told = { at, connection: line.connection, when: undefined };
      deaf.told.set(name, told);
      try {
        return await this.#ask(line, at, String(DEAF_MS));
      } catch (error) {
        // Otherwise it never got there.
        if (!String(error).includes('Detached while handling')) deaf.told.delete(name);
        throw error;
      } finally {
        told.when = Date.now();
        last = performance.now();
      }
    });
    // It is not known whether it is, so it is told again the next time.
    const over = isDeaf.catch(() => void (deaf.since = 0));
    return whileItGoesOn(over, () => Math.min(last, this.#silentSince(line)));
  }

  #silentSince(line: Line): number {
    return Math.min(...[...(this.#asked.get(line) ?? [])].map(({ since }) => since));
  }

  async #ask(line: Line, { session, world: contextId }: World, given: string): Promise<Json | undefined> {
    const all = this.#asked.get(line) ?? new Set();
    this.#asked.set(line, all);
    const one = { since: performance.now() };
    all.add(one);
    try {
      const expression = `globalThis.tabctlKeys?.(${given})`;
      const said = await line.cdp('Runtime.evaluate', { contextId, expression, returnByValue: true }, session);
      return objectIn(said, 'result')['value'];
    } finally {
      all.delete(one);
    }
  }
}

/** Asks each document on the way to the one that has the focus. Gives the last one and what it said. */
async function toFocus(
  line: Line,
  say: (at: World) => Promise<Json | undefined>,
): Promise<{ readonly at: World; readonly said: Json | undefined } | undefined> {
  let at = line.first;
  for (let deep = 0; at && deep < FRAMES; deep++) {
    const said = await say(at);
    if (!isObject(said) || !('isInFrame' in said)) return { at, said };
    at = await line.inFocus(at);
  }
  return undefined;
}

async function whileItGoesOn(work: Promise<unknown>, last: () => number): Promise<void> {
  const isOver = work.then(() => true);
  const left = (): number => last() + SILENT_MS - performance.now();
  for (let ms = left(); ms > 0; ms = left()) if (await within(ms, isOver)) return;
}

const isSame = (one: World, other: World): boolean => one.world === other.world && one.session === other.session;
