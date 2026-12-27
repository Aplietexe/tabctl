// A script that never pauses stops every other script. A second thread (watcher.ts) notices, finds the script and its line,
// and ends only that one. While no code of a script begins, both threads sleep.
import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import type { JobId } from '../../shared/names.ts';
import { AWAKE, BEAT, BEATS, LIMITS } from './watcher.ts';
import type { Cut, Watch } from './watcher.ts';

const QUIET = 5000;

export class Guard {
  readonly #shared = new Int32Array(new SharedArrayBuffer(8));
  readonly #said = new MessageChannel();
  readonly #cut: (job: JobId, line: number, forMs: number) => void;
  #timer: NodeJS.Timeout | undefined;
  #lastTurn = 0;

  /** `blocked`: a file that is written before the program is ended because nothing else helped. */
  constructor(blocked: string, cut: (job: JobId, line: number, forMs: number) => void, limits = LIMITS) {
    this.#cut = cut;
    const watch: Watch = { shared: this.#shared, said: this.#said.port2, blocked, limits };
    const worker = new Worker(new URL('watcher.ts', import.meta.url), {
      workerData: watch,
      transferList: [this.#said.port2],
    });
    worker.unref();
  }

  watch(): void {
    // The script may have been cut off a moment ago, and this would be its next loop.
    this.#hear();
    this.#lastTurn = Date.now();
    if (this.#timer) return;
    this.#timer = setInterval(() => this.#beat(), BEAT);
    Atomics.store(this.#shared, AWAKE, 1);
    Atomics.notify(this.#shared, AWAKE);
  }

  #beat(): void {
    Atomics.add(this.#shared, BEATS, 1);
    this.#hear();
    if (Date.now() - this.#lastTurn < QUIET) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
    Atomics.store(this.#shared, AWAKE, 0);
  }

  #hear(): void {
    for (;;) {
      const got = receiveMessageOnPort(this.#said.port1) as { message: Cut } | undefined;
      if (!got) return;
      const { job, line, forMs } = got.message;
      this.#cut(job, line, forMs);
    }
  }
}
