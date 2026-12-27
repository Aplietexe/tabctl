// The references that `look` gives, such as e14. Playwright counts them anew in each document, and also when a tab that
// was let go is connected again. Then an old one would mean another element, and an agent would click that. So their
// numbers never repeat in a tab, and those that an agent was shown outlive letting go.
import type { Json, JsonObject } from '../../shared/channel.ts';
import { describeReferences, giveReferences, withReference } from '../../page/references.ts';
import type { Reference } from '../../page/references.ts';
import { objectIn, textIn } from '../messages.ts';
import { within } from '../within.ts';
import { changeScript, GIVES_REFERENCES } from './inside.ts';
import type { Numbers } from './numbers.ts';
import type { Child, Worlds } from './worlds.ts';

const REFERENCE = /\b(?:f\d+)?e\d+\b/g;
/** A page that stands still answers nothing. */
const LONGEST = 2_000;
const GROUP = 'tabctl-references';

/** Those of one document. Its nodes keep their numbers as long as it is there. */
interface Kept {
  readonly frame: string;
  readonly began: number;
  readonly all: readonly { readonly node: number; readonly reference: Reference }[];
}

type Cdp = (method: string, params: JsonObject, child: Child) => Promise<JsonObject>;

export class References {
  readonly #cdp: Cdp;
  readonly #worlds: Worlds;
  readonly #sessions: () => readonly Child[];
  readonly #numbers: Numbers;
  #highest = 0;
  readonly #shown = new Set<string>();
  #kept: readonly Kept[] = [];

  constructor(cdp: Cdp, worlds: Worlds, sessions: () => readonly Child[], numbers: Numbers) {
    this.#cdp = cdp;
    this.#worlds = worlds;
    this.#sessions = sessions;
    this.#numbers = numbers;
  }

  /** Playwright's own script goes on counting where the one before it was. */
  goOn(method: string, params: JsonObject): JsonObject {
    const { expression } = params;
    if (method !== 'Runtime.evaluate' || typeof expression !== 'string') return params;
    return { ...params, expression: changeScript(expression, Math.max(this.#highest, this.#numbers.from)) };
  }

  count(method: string, params: JsonObject, result: JsonObject): void {
    const { functionDeclaration: code } = params;
    if (method !== 'Runtime.callFunctionOn' || typeof code !== 'string' || !code.includes(GIVES_REFERENCES)) return;
    this.#highest = Math.max(this.#highest, highestIn(objectIn(result, 'result')['value'] ?? null));
    this.#numbers.given(this.#highest);
  }

  /** An agent can have this text. */
  show(text: string): void {
    for (const [reference] of text.matchAll(REFERENCE)) this.#shown.add(reference);
  }

  async keep(): Promise<void> {
    if (this.#shown.size === 0) return;
    const all = this.#sessions().flatMap((child) =>
      this.#worlds.all(child).map(([world, frame]) => this.#keepIn(child, world, frame).catch(() => undefined)),
    );
    const kept = await within(LONGEST, Promise.all(all));
    this.#kept = (kept ?? []).filter((one) => one !== undefined);
    this.#shown.clear();
    for (const { all } of this.#kept) for (const { reference } of all) this.#shown.add(reference.ref);
  }

  async #keepIn(child: Child, contextId: number, frame: string): Promise<Kept | undefined> {
    const expression = `(${String(withReference)})(${JSON.stringify([...this.#shown])})`;
    const given = await this.#cdp('Runtime.evaluate', { contextId, expression, objectGroup: GROUP }, child);
    const objectId = textIn(objectIn(given, 'result'), 'objectId');
    const [about, { result: properties }] = await Promise.all([
      this.#cdp(
        'Runtime.callFunctionOn',
        { objectId, functionDeclaration: String(describeReferences), returnByValue: true },
        child,
      ),
      this.#cdp('Runtime.getProperties', { objectId, ownProperties: true }, child),
    ]);
    const { began, references } = objectIn(about, 'result')['value'] as unknown as ReturnType<
      typeof describeReferences
    >;
    if (!Array.isArray(properties) || references.length === 0) return undefined;
    const nodes = await Promise.all(
      references.map(async (_, at) => {
        const one = (properties as JsonObject[]).find(({ name }) => name === String(at)) ?? {};
        const { node = null } = await this.#cdp('DOM.describeNode', idIn(objectIn(one, 'value')), child);
        return Number(objectIn({ node }, 'node')['backendNodeId']);
      }),
    );
    const all = nodes.flatMap((node, at) => {
      const reference = references[at];
      return reference ? [{ node, reference }] : [];
    });
    return { frame, began, all };
  }

  async giveBack(): Promise<boolean> {
    const kept = this.#kept;
    this.#kept = [];
    if (kept.length === 0) return false;
    const given = async (): Promise<boolean[]> => {
      await this.#worlds.found();
      const worlds = this.#sessions().flatMap((child) =>
        this.#worlds.all(child).map(([world, frame]) => ({ child, world, frame })),
      );
      return Promise.all(
        worlds.flatMap(({ child, world, frame }) =>
          kept.filter((one) => one.frame === frame).map((one) => this.#giveIn(child, world, one).catch(() => false)),
        ),
      );
    };
    return ((await within(LONGEST, given())) ?? []).some(Boolean);
  }

  async #giveIn(child: Child, contextId: number, { began, all }: Kept): Promise<boolean> {
    const expression = 'performance.timeOrigin';
    const { result = null } = await this.#cdp(
      'Runtime.evaluate',
      { contextId, expression, returnByValue: true },
      child,
    );
    // Another document, where the same numbers are other nodes.
    if (objectIn({ result }, 'result')['value'] !== began) return false;
    const elements = await Promise.all(
      all.map(({ node }) =>
        this.#cdp(
          'DOM.resolveNode',
          { backendNodeId: node, executionContextId: contextId, objectGroup: GROUP },
          child,
        ).then(
          (given) => idIn(objectIn(given, 'object')),
          () => ({ value: null }),
        ),
      ),
    );
    await this.#cdp(
      'Runtime.callFunctionOn',
      {
        executionContextId: contextId,
        functionDeclaration: String(giveReferences),
        arguments: [{ value: all.map(({ reference }) => ({ ...reference })) }, ...elements],
      },
      child,
    );
    void this.#cdp('Runtime.releaseObjectGroup', { objectGroup: GROUP }, child).catch(() => {});
    return true;
  }
}

/** In what Playwright's script gives for a snapshot. There an object is the list "o", name, value, name, value … */
function highestIn(value: Json): number {
  if (!Array.isArray(value)) return 0;
  const [kind, ...inside] = value as readonly Json[];
  return inside.reduce<number>((highest, one, at) => {
    // Its name, which is no value. Text of a page can only be a value.
    if (kind === 'o' && at % 2 === 0) return highest;
    const isReference = kind === 'o' && inside[at - 1] === 'ref' && typeof one === 'string';
    return Math.max(highest, isReference ? Number(/e(\d{1,9})$/.exec(one)?.[1] ?? 0) : highestIn(one));
  }, 0);
}

const idIn = (handle: JsonObject): { objectId: string } => ({ objectId: textIn(handle, 'objectId') });
