// What a script holds of Playwright. All scripts share one connection, so each gets objects of its own that stand for the
// shared ones: whatever it calls passes through here, and so does whatever Playwright calls of the script's.
import { kindOf } from '../relay/inside.ts';

type Any = (...given: unknown[]) => unknown;
export type Method = (real: object, given: readonly unknown[]) => unknown;

export interface Rules {
  method(kind: string, name: string): Method | undefined;
  call(about: Call, run: () => unknown): unknown;
  callback(about: Callback, run: () => unknown): unknown;
}
export interface Call {
  readonly real: object;
  readonly name: string;
  readonly given: readonly unknown[];
}
export interface Callback {
  readonly name: string;
  readonly event: string;
  readonly given: readonly unknown[];
  /** Nobody needs what it gives back at once. */
  readonly later: boolean;
}

/** Their functions run in the page. They travel as text. */
const FOR_PAGE =
  /^(evaluate|evaluateHandle|evaluateAll|\$eval|\$\$eval|waitForFunction|addInitScript|register|toMatch\w*)$/;
const LISTENS = /^(on|once|addListener|prependListener|prependOnceListener|off|removeListener)$/;
/** What Playwright asks a function of the script while it goes on, such as whether an address fits. */
const AT_ONCE = /^(waitForURL|waitForNavigation|frame|setTestIdAttribute)$/;

/** What scripts gave, by what Playwright got for it. One that is in `store` can come back from another script. */
const GIVEN = new WeakMap<object, Any>();
export const asGiven = (run: unknown): unknown => (typeof run === 'function' ? (GIVEN.get(run) ?? run) : run);

const isPlain = (value: object): boolean => {
  const from: unknown = Object.getPrototypeOf(value);
  return from === Object.prototype || from === null;
};

export class Membrane {
  readonly #rules: Rules;
  readonly #inside = new WeakMap<object, object>();
  readonly #real = new WeakMap<object, object>();
  readonly #functions = new WeakMap<Any, Map<string, Any>>();

  constructor(rules: Rules) {
    this.#rules = rules;
  }

  give(value: unknown): unknown {
    if (typeof value !== 'object' || value === null) return value;
    if (value instanceof Promise) return value.then((result: unknown) => this.give(result));
    if (Array.isArray(value)) return value.some((one) => kindIn(one)) ? value.map((one) => this.give(one)) : value;
    const kind = kindOf(value);
    if (kind === undefined)
      // Such as what tells a function of `exposeBinding` where it was called.
      return isPlain(value) && Object.values(value).some(kindIn)
        ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, this.give(one)]))
        : value;
    const known = this.#inside.get(value) ?? this.#standFor(value, kind);
    this.#inside.set(value, known);
    this.#real.set(known, value);
    return known;
  }

  take(value: unknown): unknown {
    if (typeof value !== 'object' || value === null) return value;
    const real = this.#real.get(value);
    if (real) return real;
    if (Array.isArray(value)) return value.map((one) => this.take(one));
    if (!isPlain(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, this.take(one)]));
  }

  #standFor(real: object, kind: string): object {
    const methods = new Map<string, Any>();
    return new Proxy(real, {
      get: (_, name) => {
        const value: unknown = Reflect.get(real, name, real);
        if (typeof name !== 'string' || name.startsWith('_') || name === 'constructor') return value;
        if (typeof value !== 'function') return this.give(value);
        const method = methods.get(name) ?? this.#method(real, kind, name, value as Any);
        methods.set(name, method);
        return method;
      },
    });
  }

  #method(real: object, kind: string, name: string, own: Any): Any {
    const method = this.#rules.method(kind, name) ?? ((_, given) => own.apply(real, [...given]));
    return (...args) => {
      const given = FOR_PAGE.test(name) ? args.map((one) => this.take(one)) : this.#taken(name, args);
      return this.give(this.#rules.call({ real, name, given }, () => method(real, given)));
    };
  }

  #taken(name: string, args: readonly unknown[]): readonly unknown[] {
    const event = typeof args[0] === 'string' ? args[0] : '';
    return args.map((one, at) => {
      if (typeof one === 'function') return this.#called(one as Any, name, event, at);
      const taken = this.take(one);
      if (typeof taken !== 'object' || taken === null || !isPlain(taken)) return taken;
      // Such as `{ predicate }` of waitForEvent.
      return Object.fromEntries(
        Object.entries(taken).map(([key, value]) => [
          key,
          typeof value === 'function' ? this.#called(value as Any, name, event, at) : value,
        ]),
      );
    });
  }

  /** The same one each time, or it could not be taken off again. */
  #called(run: Any, method: string, event: string, at: number): Any {
    const name = method === 'unroute' ? 'route' : method;
    const how = LISTENS.test(name) ? `on ${event}` : name;
    const known = this.#functions.get(run) ?? new Map<string, Any>();
    this.#functions.set(run, known);
    const made =
      known.get(how) ??
      ((...given: unknown[]) => {
        const later = !AT_ONCE.test(name) && !(at === 0 && name.startsWith('route'));
        return this.#rules.callback({ name, event, given, later }, () => run(...given.map((one) => this.give(one))));
      });
    known.set(how, made);
    GIVEN.set(made, run);
    return made;
  }
}

const kindIn = (value: unknown): boolean => typeof value === 'object' && value !== null && kindOf(value) !== undefined;
