// What is still going on for a script when it ends. Its answer waits for that.
import type { Script } from '../seams.ts';

export class Busy {
  readonly #work = new Map<Script, Set<Promise<void>>>();

  keep(script: Script, work: Promise<void>): void {
    const all = this.#work.get(script) ?? new Set();
    this.#work.set(script, all.add(work));
    void work.then(() => all.delete(work) && all.size === 0 && this.#work.delete(script));
  }

  async over(script: Script): Promise<void> {
    for (let open; (open = this.#work.get(script));) await Promise.all(open);
  }
}
