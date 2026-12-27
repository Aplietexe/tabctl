// The calls of a page to functions that a script gave it, such as with `exposeFunction`. Playwright asks the browser for
// `Runtime.addBinding` and gets the same here, but in every document, before its first script, and without
// `Runtime.enable` (src/page/calls.ts).
import { randomUUID } from 'node:crypto';
import { setImmediate as turn } from 'node:timers/promises';
import { hears, speaks } from '../../page/calls.ts';
import type { Json, JsonObject } from '../../shared/channel.ts';
import { isObject, textIn } from '../messages.ts';
import { BINDING, hidden } from './inside.ts';
import type { Own, Said } from './own.ts';
import type { Child, Line, Worlds } from './worlds.ts';

const ADD_SCRIPT = 'Page.addScriptToEvaluateOnNewDocument';
const REMOVE_SCRIPT = 'Page.removeScriptToEvaluateOnNewDocument';
const SETS_SCRIPT = new Set([ADD_SCRIPT, REMOVE_SCRIPT]);

export function wantsCalls(method: string, params: JsonObject): boolean | undefined {
  if (params['name'] !== BINDING) return undefined;
  return { 'Runtime.addBinding': true, 'Runtime.removeBinding': false }[method];
}

export class Calls {
  readonly #line: Line;
  readonly #own: Own;
  readonly #worlds: Worlds;
  #isOn = false;
  /** Another one for each connection: our script world of the one before is still there and would answer to it. */
  #link = '';
  readonly #scripts = new Map<Child, Promise<string>[]>();
  /** Calls that wait until Playwright knows the document they come from. */
  readonly #waiting = new Map<Child, Promise<void>>();

  constructor(line: Line, own: Own, worlds: Worlds) {
    this.#line = line;
    this.#own = own;
    this.#worlds = worlds;
  }

  get isOn(): boolean {
    return this.#isOn;
  }

  async turn(on: boolean, sessions: readonly Child[]): Promise<void> {
    this.#isOn = on;
    if (on) {
      await Promise.all(sessions.map((child) => this.start(child)));
      return;
    }
    const all = [...this.#scripts];
    this.#scripts.clear();
    await Promise.all(
      all.flatMap(([child, scripts]) =>
        scripts.map(async (script) => {
          // the frame can be gone, and its scripts with it
          await this.#line.cdp(REMOVE_SCRIPT, { identifier: await script }, child).catch(() => {});
        }),
      ),
    );
  }

  /**
   * After Playwright has set a script for the documents to come, or taken it back, it does the same in those that are
   * there. It leaves out those whose script worlds it does not know, such as one that came a moment ago.
   */
  async settled(method: string, child: Child): Promise<void> {
    if (SETS_SCRIPT.has(method)) await this.#worlds.found(child);
  }

  /** For every document of this session, also the one that is there. Goes out before anything lets the page of it run. */
  async start(child: Child): Promise<void> {
    if (!this.#isOn) return;
    if (child === null) {
      this.#link = `_${randomUUID()}`;
      this.#scripts.clear();
    }
    const add = async (source: string, more: JsonObject = {}): Promise<string> => {
      const params = { source, runImmediately: true, ...more };
      return textIn(await this.#line.cdp(ADD_SCRIPT, params, child), 'identifier');
    };
    const link = JSON.stringify(this.#link);
    const scripts = [
      add(`(${String(hears)})(${link})`, { worldName: this.#own.name }),
      add(`(${String(speaks)})(${JSON.stringify(hidden(BINDING))}, ${link})`),
    ];
    this.#scripts.set(child, scripts);
    await Promise.all(scripts);
  }

  /** Our script world in some document says that the page called. Playwright gets the calls of a session in their order. */
  called({ more, from }: Said): void {
    if (typeof more !== 'string') return;
    const { session: child } = from;
    // At once where that is possible: the document can go away with what the browser says next.
    if (!this.#waiting.has(child) && this.#tell(more, from)) return;
    const done = Promise.resolve(this.#waiting.get(child))
      .then(() => turn())
      .then(() => this.#worlds.found(child))
      .then(() => void this.#tell(more, from))
      .finally(() => {
        if (this.#waiting.get(child) === done) this.#waiting.delete(child);
      });
    this.#waiting.set(child, done);
  }

  #tell(payload: string, { session: child, world }: Said['from']): boolean {
    const place = this.#own.placeOf(child, world);
    const main = place && this.#worlds.main(child, place.frame);
    if (!place || main === undefined) return false;
    const told = place.isThere ? payload : unanswered(payload);
    this.#line.emit('Runtime.bindingCalled', { name: BINDING, payload: told, executionContextId: main }, child);
    return true;
  }
}

/**
 * The same call without anybody who waits for its answer. For one from a document that is gone: the function has to run,
 * and Playwright knows only the document after it, whose own calls have the same numbers.
 */
function unanswered(payload: string): string {
  const call = JSON.parse(payload) as Json;
  return isObject(call) ? JSON.stringify({ ...call, seq: 0 }) : payload;
}
