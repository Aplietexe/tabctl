// A script's own timers. They end with it, and what they call begins in a turn of its own (turns.ts).
import { promisify } from 'node:util';

type Call = (...given: unknown[]) => unknown;
type Runs = (run: () => unknown) => void;

export class Timers {
  readonly #run: Runs;
  readonly #waiting = new Set<NodeJS.Timeout>();
  #over = false;

  constructor(run: Runs) {
    this.#run = run;
  }

  get names(): Readonly<Record<string, unknown>> {
    const start =
      (repeats: boolean) =>
      (call: Call, ms?: number, ...given: unknown[]) => {
        if (typeof call !== 'function') throw new TypeError('A timer wants a function first.');
        if (repeats) return this.#add(setInterval(() => this.#run(() => call(...given)), ms));
        const timer = this.#add(
          setTimeout(() => {
            this.#waiting.delete(timer);
            this.#run(() => call(...given));
          }, ms),
        );
        return timer;
      };
    const stop = (timer: NodeJS.Timeout): void => {
      clearTimeout(timer);
      this.#waiting.delete(timer);
    };
    const once = start(false);
    // What util.promisify(setTimeout) gives in Node.
    Object.defineProperty(once, promisify.custom, { value: Reflect.get(setTimeout, promisify.custom) });
    return {
      setTimeout: once,
      setInterval: start(true),
      setImmediate: (call: Call, ...given: unknown[]) => once(call, 0, ...given),
      clearTimeout: stop,
      clearInterval: stop,
      clearImmediate: stop,
    };
  }

  #add(timer: NodeJS.Timeout): NodeJS.Timeout {
    if (this.#over) clearTimeout(timer);
    else this.#waiting.add(timer);
    return timer;
  }

  end(): void {
    this.#over = true;
    for (const timer of this.#waiting) clearTimeout(timer);
    this.#waiting.clear();
  }
}
