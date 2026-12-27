// What Playwright set up in a tab: which domains it listens to, what it pretends, which scripts run in new documents.
// The browser forgets all of it when it lets go of the tab, so it is said again after connecting again.
import type { JsonObject } from '../../shared/channel.ts';
import { textIn } from '../messages.ts';

const ADD_SCRIPT = 'Page.addScriptToEvaluateOnNewDocument';
const REMOVE_SCRIPT = 'Page.removeScriptToEvaluateOnNewDocument';
const STAYS = /^\w+\.(enable|startScreencast|emulateNetworkConditions\w*|addBinding)$/;
/** Not all that is called `set…` stays in force: `DOM.setFileInputFiles` gives the page its files, and must do it once. */
const SETS =
  /^(Debugger|Emulation|Input|Network|Page|Runtime|Target)\.set(?!Breakpoint|Cookies?$|DocumentContent$|ReturnValue$|ScriptSource$|VariableValue$|WebLifecycleState$)\w+$/;
const UNDOES: readonly [RegExp, string][] = [
  [/^(\w+)\.disable$/, '$1.enable'],
  [/^(\w+)\.clear(\w+)$/, '$1.set$2'],
  [/^(\w+)\.stopScreencast$/, '$1.startScreencast'],
];

/** Says something that stays in force. Saying it twice does no harm. */
export const setsUp = (method: string): boolean => staysSet(method) || method === ADD_SCRIPT;
const staysSet = (method: string): boolean => STAYS.test(method) || SETS.test(method);
/** The browser's own no. Without a connection the words are the extension's. */
const isRefusal = (error: unknown): boolean => error instanceof Error && error.message.startsWith('{"code":');

type Send = (method: string, params: JsonObject) => Promise<JsonObject>;

export class Setup {
  readonly #said = new Map<string, JsonObject>();
  /** By the name that Playwright was given first. The browser gives a new one each time. */
  readonly #scripts = new Map<string, { readonly params: JsonObject; now: string }>();

  async send(method: string, params: JsonObject, send: Send): Promise<JsonObject> {
    if (method === REMOVE_SCRIPT) {
      const name = textIn(params, 'identifier');
      const script = this.#scripts.get(name);
      this.#scripts.delete(name);
      return send(method, { identifier: script?.now ?? name });
    }
    if (method === ADD_SCRIPT) {
      const result = await send(method, params);
      const name = textIn(result, 'identifier');
      this.#scripts.set(name, { params, now: name });
      return result;
    }
    const before = this.#said.get(method);
    this.note(method, params);
    try {
      return await send(method, params);
    } catch (error) {
      // What is refused once is refused each time, and the tab could never be connected again.
      if (isRefusal(error) && this.#said.get(method) === params) {
        this.#said.delete(method);
        if (before) this.#said.set(method, before);
      }
      throw error;
    }
  }

  note(method: string, params: JsonObject): void {
    for (const [undoes, what] of UNDOES) if (undoes.test(method)) this.#said.delete(method.replace(undoes, what));
    if (!staysSet(method)) return;
    // last in line, as when it was said
    this.#said.delete(method);
    this.#said.set(method, params);
  }

  get(method: string): JsonObject | undefined {
    return this.#said.get(method);
  }

  /** `done`: what was said again already, because it had to come first. */
  async sayAgain(send: Send, done: readonly string[]): Promise<void> {
    // It was said already if the browser cut the connection only after that.
    const again = (method: string, params: JsonObject): Promise<unknown> =>
      send(method, params).catch((error: Error) => {
        if (!error.message.includes('already active')) throw error;
      });
    await Promise.all([
      ...[...this.#said].filter(([method]) => !done.includes(method)).map(([method, params]) => again(method, params)),
      ...[...this.#scripts.values()].map(async (script) => {
        // Not in the document that is there: they ran in it before.
        const { runImmediately: _, ...params } = script.params;
        script.now = textIn(await send(ADD_SCRIPT, params), 'identifier');
      }),
    ]);
  }
}
