// Which script worlds the frames of a tab have. Playwright asks with `Runtime.enable`, but that changes how the page's
// console behaves, and bot checks look for it. So the worlds are found another way, and Playwright gets the same events.
//
// The way: a node looked up without naming a world comes back in the page's own, and its handle carries that world's
// number. The page's own world is only named, never entered.
import { setTimeout as sleep } from 'node:timers/promises';
import type { JsonObject } from '../../shared/channel.ts';
import { drawAnyway } from '../../page/drawing.ts';
import { objectIn, textIn } from '../messages.ts';
import { isBehindWarning } from './warnings.ts';

/** Null is the tab's own session, the others are those of frames that run apart. */
export type Child = string | null;

export interface Line {
  cdp(method: string, params: JsonObject, child: Child): Promise<JsonObject>;
  emit(method: string, params: JsonObject, child: Child): void;
}

/** When a warning is gone, the browser refuses commands for some milliseconds more. */
const STILL_REFUSES = 1_000;

const numberIn = (handle: string): number => Number(handle.split('.')[1]);
const keyOf = (child: Child, frame: string): string => `${child ?? ''} ${frame}`;

export class Worlds {
  readonly #line: Line;
  readonly #met: (child: Child, frame: string) => void;
  readonly #known = new Map<Child, Map<number, { readonly frame: string; readonly main: boolean }>>();
  /** Several lookups of one frame can be on their way. Only the newest counts. */
  readonly #turns = new Map<string, number>();
  readonly #looking = new Map<Promise<void>, Child>();
  #turn = 0;
  /** The name of Playwright's own world. It has one for each page. */
  #name: string | undefined;

  constructor(line: Line, met: (child: Child, frame: string) => void) {
    this.#line = line;
    this.#met = met;
  }

  isMain(child: Child, params: JsonObject): boolean {
    const { contextId, executionContextId } = params;
    const world = contextId ?? executionContextId ?? numberIn(textIn(params, 'objectId'));
    return typeof world === 'number' && this.#known.get(child)?.get(world)?.main === true;
  }

  look(child: Child, frame: string): void {
    if (this.#name === undefined) return;
    // The frame went away or moved on. Then there is an event for that, and with it another look.
    const looking = this.#insist(child, frame, this.#name).catch(() => {});
    this.#looking.set(looking, child);
    void looking.then(() => this.#looking.delete(looking));
  }

  async #insist(child: Child, frame: string, worldName: string): Promise<void> {
    for (const end = Date.now() + STILL_REFUSES; ;) {
      const making = this.create(child, { frameId: frame, worldName, grantUniveralAccess: true });
      const turn = this.#turn;
      try {
        await making;
        return;
      } catch (error) {
        const isNewest = this.#turns.get(keyOf(child, frame)) === turn;
        if (!isBehindWarning(error) || !isNewest || Date.now() > end) throw error;
      }
      await sleep(20);
    }
  }

  async found(only?: Child): Promise<void> {
    const looking = (): Promise<void>[] =>
      [...this.#looking].flatMap(([work, child]) => (only === undefined || child === only ? work : []));
    for (let now; (now = looking()).length > 0;) await Promise.all(now);
  }

  /** `Page.createIsolatedWorld`, which gives the world that is there if it has this name already. */
  async create(child: Child, params: JsonObject): Promise<JsonObject> {
    const frame = textIn(params, 'frameId');
    this.#name = textIn(params, 'worldName');
    const turn = ++this.#turn;
    const key = keyOf(child, frame);
    this.#turns.set(key, turn);
    const objectGroup = `tabctl-${turn}`;
    const cdp = (method: string, more: JsonObject) => this.#line.cdp(method, more, child);

    const result = await cdp('Page.createIsolatedWorld', params);
    this.#met(child, frame);
    const own = Number(result['executionContextId']);
    const [found] = await Promise.all([
      cdp('Runtime.evaluate', { contextId: own, expression: 'document', objectGroup }),
      cdp('Runtime.evaluate', { contextId: own, expression: `(${String(drawAnyway)})()` }),
    ]);
    const { node } = await cdp('DOM.describeNode', { objectId: textIn(objectIn(found, 'result'), 'objectId') });
    const { backendNodeId = null } = objectIn({ node: node ?? null }, 'node');
    const there = await cdp('DOM.resolveNode', { backendNodeId, objectGroup });
    const main = numberIn(textIn(objectIn(there, 'object'), 'objectId'));
    void cdp('Runtime.releaseObjectGroup', { objectGroup }).catch(() => {});

    if (this.#turns.get(key) !== turn) return result;
    this.#turns.delete(key);
    // Playwright drops what is on its way to a world that goes, such as the answer to a call of the page. The same worlds
    // are found again when a document is looked at twice. For another document they were forgotten before.
    if (this.main(child, frame) === main && this.own(child, frame) === own) return result;
    this.forget(child, frame);
    this.#tell(child, main, frame, '');
    this.#tell(child, own, frame, this.#name);
    return result;
  }

  #tell(child: Child, id: number, frame: string, name: string): void {
    const known = this.#known.get(child) ?? new Map<number, { frame: string; main: boolean }>();
    this.#known.set(child, known);
    known.set(id, { frame, main: !name });
    const auxData = { isDefault: !name, type: name ? 'isolated' : 'default', frameId: frame };
    const context = { id, name, origin: '', uniqueId: `${child ?? ''}.${id}`, auxData };
    this.#line.emit('Runtime.executionContextCreated', { context }, child);
  }

  /** Playwright's own world in a frame. The page cannot see what runs there. */
  own = (child: Child, frame: string): number | undefined => this.#in(child, frame, false);
  main = (child: Child, frame: string): number | undefined => this.#in(child, frame, true);
  #in(child: Child, frame: string, main: boolean): number | undefined {
    for (const [id, world] of this.#known.get(child) ?? []) if (world.frame === frame && world.main === main) return id;
    return undefined;
  }

  all = (child: Child): (readonly [world: number, frame: string])[] =>
    [...(this.#known.get(child) ?? [])].filter(([, world]) => !world.main).map(([id, { frame }]) => [id, frame]);

  forget(child: Child, frame?: string): void {
    const known = this.#known.get(child);
    for (const [id, world] of known ?? [])
      if (frame === undefined || world.frame === frame) {
        known?.delete(id);
        const gone = { executionContextId: id, executionContextUniqueId: `${child ?? ''}.${id}` };
        this.#line.emit('Runtime.executionContextDestroyed', gone, child);
      }
  }
}
