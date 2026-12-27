// How this program ends for an update. It has promised to, and watches by itself for the new version to be the one in use:
// whoever ordered the update can be gone by then.
import { setTimeout as sleep } from 'node:timers/promises';
import { currentVersion } from '../../shared/home.ts';
import type { Leaving } from '../shell/jobs.ts';
import { within } from '../within.ts';
import type { Handover } from './handover.ts';

export interface Around {
  readonly handover: Pick<Handover, 'promises' | 'staysAfterAll' | 'leaves' | 'browserEnded'>;
  /** Does the promise still hold? It is called off when the new version does not come. */
  isLeaving(): boolean;
  replaced(): void;
  saved(): Promise<void>;
  reloadExtension(): Promise<unknown>;
  end(): void;
  readonly failed: (error: unknown) => void;
}

/** With a slow disk. A program that stays any longer keeps the next one from starting. */
const LONGEST_END = 8_000;

export class Leave {
  readonly #around: Around;
  #how: Leaving | undefined;
  /** There is no way back. */
  ends = false;

  constructor(around: Around) {
    this.#around = around;
  }

  /** Only the newest order counts. One that was called off can still be watched when the next one comes. */
  async promised(how: Leaving): Promise<void> {
    this.#how = how;
    try {
      await this.#around.handover.promises();
    } catch (error) {
      await this.#stays(how);
      throw error;
    }
    void this.#watch(how).catch(this.#around.failed);
  }

  async #watch(how: Leaving): Promise<void> {
    while (this.#how === how && this.#around.isLeaving()) {
      if (how.to === undefined || (await currentVersion()) === how.to) this.#around.replaced();
      else await sleep(50);
    }
    if (!this.ends) await this.#stays(how);
  }
  async #stays(how: Leaving): Promise<void> {
    if (this.#how !== how) return;
    this.#how = undefined;
    await this.#around.handover.staysAfterAll();
  }

  /** What it would have handed over goes with the browser. */
  async browserEnded(): Promise<void> {
    if (!this.ends) await this.#around.handover.browserEnded();
  }

  end(key: string): void {
    this.ends = true;
    const work = async (): Promise<void> => {
      await this.#around.saved();
      await this.#around.handover.leaves(key).catch(this.#around.failed);
      if (this.#how?.reloadExtension) await this.#around.reloadExtension();
    };
    void within(LONGEST_END, work().catch(this.#around.failed)).then(() => this.#around.end());
  }
}
