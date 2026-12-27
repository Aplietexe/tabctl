// What a check of the installed product says while it goes on, one line for each thing that is looked at.
import { reason } from '../../end-to-end/support/wait.ts';
import { note } from '../../harness/record.ts';

export class Checks {
  readonly #start = Date.now();
  readonly #only: RegExp;
  failed = 0;

  /** `only`: words in the names of parts, with | between. */
  constructor(only = '') {
    this.#only = new RegExp(only, 'i');
  }

  readonly is = (right: boolean, what: string, seen: unknown = ''): void => {
    if (!right) this.failed += 1;
    const time = `${((Date.now() - this.#start) / 1000).toFixed(1)} s`.padStart(8);
    console.log(`${right ? 'ok  ' : 'FAIL'} ${time}  ${what}`);
    note('test', `${right ? 'holds' : 'DOES NOT HOLD'}: ${what}`);
    if (right) return;
    const text = typeof seen === 'string' ? seen : JSON.stringify(seen, null, 1);
    console.log(`        ${text.slice(0, 3000).replaceAll('\n', '\n        ')}`);
  };

  /** What comes after it goes on, also when this breaks off. */
  async part(name: string, work: () => Promise<void>): Promise<void> {
    if (this.#only.test(name)) await this.always(name, work);
  }

  /** For what the other parts need. Gives back whether all of it holds. */
  async always(name: string, work: () => Promise<void>): Promise<boolean> {
    const before = this.failed;
    console.log(`\n${name}`);
    await work().catch((error: unknown) => this.is(false, 'it broke off', reason(error)));
    return this.failed === before;
  }
}
