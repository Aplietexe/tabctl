import { step } from '../../core/jobs.ts';
import type { CallId, JobEvent, JobOrder, Jobs, ReaderId, Reply } from '../../core/jobs.ts';
import { write } from '../../core/jobs-saved.ts';
import type { UpdateId } from '../../core/jobs-hold.ts';
import type { JobId, TabId } from '../../shared/names.ts';
import type { Answer, Ask, AskRun } from '../../shared/wire.ts';
import { forDisk } from '../kept.ts';
import type { Final, Note } from '../kept.ts';
import type { Order } from '../scripts/script.ts';
import { answerTo, listed } from './answers.ts';
import type { Around as Naming } from './answers.ts';
import type { Disk } from './disk.ts';
import { Alarm, Core } from './queue.ts';
import type { Queue } from './queue.ts';

type State = Jobs<Note, Final>;
type Event = JobEvent<Note, Final>;
type Told = Reply<Note, Final>;

export interface Around {
  readonly queue: Queue;
  readonly disk: Disk;
  readonly version: string;
  tabsOf(job: JobId): readonly TabId[];
  run(order: Order): void;
  stop(job: JobId, by: 'agent' | 'person'): void;
  forget(job: JobId): void;
  /** This program has promised to end. It is still the one in use until `to` is. */
  promised(how: Leaving): Promise<void>;
  end(): void;
}

export interface Leaving {
  readonly to?: string;
  readonly reloadExtension: boolean;
}

export class JobShell {
  readonly #around: Around;
  readonly #core: Core<State, Event, JobOrder<Note, Final>>;
  readonly #alarm = new Alarm(() => this.#core.send({ on: 'time' }));
  readonly #readers = new Map<ReaderId, (what: Told) => void>();
  /** What was sent, until it runs. It never reaches the disk: a script can hold a password. */
  readonly #orders = new Map<JobId, Order>();
  readonly #stoppedByAgent = new Set<JobId>();
  #count = 0;

  constructor(around: Around, [state, orders]: readonly [State, readonly JobOrder<Note, Final>[]]) {
    this.#around = around;
    this.#core = new Core(around.queue, state, step, (order) => this.#carryOut(order));
    around.queue.add(() => this.#core.carryOut(orders));
  }

  get state(): State {
    return this.#core.state;
  }
  send(event: Event): void {
    this.#core.send(event);
  }

  async handle(ask: Exclude<Ask, { ask: 'inherit' | 'front' }>): Promise<Answer> {
    const { version } = this.#around;
    switch (ask.ask) {
      case 'run':
        return this.#run(ask);
      case 'collect': {
        const { had, waitMs, at } = ask;
        const job = ask.job as JobId;
        return this.#answer(await this.#asks((reader) => ({ on: 'collect', job, reader, had, waitMs })), at);
      }
      case 'stop': {
        const job = ask.job as JobId;
        this.#stoppedByAgent.add(job);
        const ended = this.state.jobs.get(job)?.life.is === 'over';
        const reply = await this.#asks((reader) => ({ on: 'stop', job, reader }));
        return this.#answer(reply, ask.at, ended ? 'ended before' : 'stopped now');
      }
      case 'list':
        return listed(this.state, ask.at, (job) => this.#around.tabsOf(job));
      case 'interrupt':
        this.send({ on: 'interrupt', call: ask.call as CallId });
        return { ok: true, parts: [] };
      case 'version':
        return { ok: true, parts: [], version };
      case 'hold':
        return this.#update(await this.#asks((reader) => ({ on: 'hold', by: idOf(ask), reader, forMs: ask.forMs })));
      case 'switch': {
        const reply = await this.#asks((reader) => ({ on: 'switch', by: idOf(ask), reader }));
        if (reply.is !== 'ready') return this.#update(reply);
        try {
          await this.#around.promised(ask);
          return this.#update(reply);
        } catch (error) {
          // It cannot say on disk what goes along, so it stays.
          this.send({ on: 'release', by: idOf(ask), reader: ++this.#count as ReaderId });
          const why = error instanceof Error ? error.message : 'unknown';
          return { ok: false, parts: [{ text: why }], version };
        }
      }
      case 'sure':
      case 'release':
        return this.#update(await this.#asks((reader) => ({ on: ask.ask, by: idOf(ask), reader })));
    }
  }

  async #run(ask: AskRun): Promise<Answer> {
    const { code: text, files, at, waitMs } = ask;
    const job = ask.job as JobId;
    const tab = ask.tab === undefined ? undefined : (Number(ask.tab) as TabId);
    if (!this.#orders.has(job)) this.#orders.set(job, { job, text, tab, files, at });
    const call = ask.call as CallId;
    return this.#answer(await this.#asks((reader) => ({ on: 'submitted', job, call, reader, waitMs })), at);
  }

  #asks(event: (reader: ReaderId) => Event): Promise<Told> {
    const reader = ++this.#count as ReaderId;
    return new Promise((done) => {
      this.#readers.set(reader, done);
      this.send(event(reader));
    });
  }

  #answer(reply: Told, at: string, stop?: Naming['stop']): Answer {
    return answerTo(reply, { at, version: this.#around.version, stop });
  }
  #update(reply: Told): Answer {
    return answerTo(reply, { at: '', version: this.#around.version });
  }

  #carryOut(order: JobOrder<Note, Final>): void {
    const { disk } = this.#around;
    switch (order.do) {
      case 'save':
        return void disk.saveJob(order.job, write(this.state, order.job, FOR_DISK)).then(
          () => this.send({ on: 'saved', job: order.job }),
          (error: unknown) => this.send({ on: 'not saved', job: order.job, why: String(error) }),
        );
      case 'run': {
        const what = this.#orders.get(order.job);
        this.#orders.delete(order.job);
        return what && this.#around.run(what);
      }
      case 'stop':
        return this.#around.stop(order.job, this.#stoppedByAgent.has(order.job) ? 'agent' : 'person');
      case 'forget':
        this.#stoppedByAgent.delete(order.job);
        void disk.forgetJob(order.job);
        return this.#around.forget(order.job);
      case 'reply':
        this.#readers.get(order.to)?.(order.what);
        return void this.#readers.delete(order.to);
      case 'end':
        return this.#around.end();
      case 'wake':
        return this.#alarm.set(order.at);
    }
  }
}

const FOR_DISK = {
  note: forDisk,
  answer: (final: Final): Final => ({ ...final, notes: final.notes.map(forDisk) }),
};

/** An updating command of before says no number. Then it is a new one each time, and lets go of nothing. */
/** Those that say no number are one and the same. */
const idOf = ({ update = '' }: { readonly update?: string }): UpdateId => update as UpdateId;
