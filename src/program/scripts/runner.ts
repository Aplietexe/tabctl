// Runs scripts. Each begins with its tab, ends once, whoever ends it, and leaves its tabs as it found them.
import type { Page } from 'playwright-core';
import type { JobId, TabId } from '../../shared/names.ts';
import type { Final } from '../kept.ts';
import { compile, lineAt } from './code.ts';
import type { Listeners } from './listeners.ts';
import { namesFor } from './names.ts';
import type { Tools } from './names.ts';
import { membraneFor } from './own.ts';
import type { Hands } from './own.ts';
import { Script } from './script.ts';
import type { End, Order } from './script.ts';
import { namesUsed } from './used.ts';

export interface Around {
  readonly hands: Hands;
  readonly tools: Tools;
  readonly listeners: Listeners;
  watch(): void;
  began(script: Script): void;
  use(script: Script, tab: TabId | undefined): Promise<Page>;
  ended(job: JobId, how: End['how']): void;
  report(script: Script, end: End): Promise<Final>;
  over(script: Script): Promise<void>;
  answered(job: JobId, final: Final): void;
}

/** What cannot be called off mostly takes less, such as closing a tab. */
const CEASES = 2_000;

export class Runner {
  readonly #around: Around;
  readonly #scripts = new Map<JobId, Script>();

  constructor(around: Around) {
    this.#around = around;
  }

  get(job: JobId): Script | undefined {
    return this.#scripts.get(job);
  }

  async run(order: Order): Promise<void> {
    const around = this.#around;
    const script = new Script(order, () => around.watch());
    this.#scripts.set(script.job, script);
    around.began(script);
    script
      .turn(() => this.#start(script))
      .then(
        (gave) => script.end({ how: 'finished', gave }),
        (error: unknown) => script.end({ how: 'failed', error }),
      );
    const end = await script.ended;
    around.ended(script.job, end.how);
    if (end.how === 'stopped' || end.how === 'frozen') {
      script.cutOff();
      around.listeners.stopped(script);
    }
    await script.ceased(CEASES);
    const final = await around.report(script, end);
    await around.over(script);
    around.answered(script.job, final);
    this.#scripts.delete(script.job);
  }

  stop(job: JobId, by: 'agent' | 'person'): void {
    const script = this.#scripts.get(job);
    script?.end({ how: 'stopped', by });
    script?.cutOff();
  }

  /** It never paused, and was cut off at this line. If its answer is given already, what it still listened to was it. */
  frozen(job: JobId, line: number, forMs: number): void {
    const { listeners } = this.#around;
    const script = this.#scripts.get(job) ?? listeners.scriptOf(job);
    if (!script) return;
    script.end({ how: 'frozen', at: lineAt(script.order, line), forMs });
    script.cutOff();
    listeners.stopped(script);
  }

  async #start(script: Script): Promise<unknown> {
    const { hands, tools } = this.#around;
    const { order } = script;
    // A script that cannot be read should not open a tab.
    const run = compile(order, NAMES);
    const membrane = membraneFor(script, hands);
    // Nor should one that only opens others leave an empty one behind.
    const wanted = order.tab !== undefined || (namesUsed(run())?.has('page') ?? true);
    const page = wanted ? await this.#around.use(script, order.tab) : undefined;
    if (order.tab === undefined) script.blank = page;
    script.ran = true;
    const names = namesFor(script, tools, membrane, page, hands.browser.context);
    return run(...NAMES.map((name) => names[name]))();
  }
}

const NAMES = [
  'page',
  'open',
  'look',
  'tabs',
  'tab',
  'chrome',
  'login',
  'give',
  'secret',
  'keep',
  'store',
  'sleep',
  'log',
  'fs',
  'context',
  'files',
  'require',
  'setTimeout',
  'setInterval',
  'setImmediate',
  'clearTimeout',
  'clearInterval',
  'clearImmediate',
] as const;
