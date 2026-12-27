import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { Place } from '../shared/names.ts';
import { Lost, NotReached } from '../shared/reach.ts';
import { parseFromMachine } from '../shared/wire-in.ts';
import type { Answer, Ask, FileStep, FromMachine, Stepped, ToMachine, UpdateStep } from '../shared/wire.ts';
import { asLine, eachMessage } from './lines.ts';

/** Never asks for a password, and notices within 15 s that the other machine went to sleep. */
const SSH = ['BatchMode=yes', 'ConnectTimeout=10', 'ServerAliveInterval=5', 'ServerAliveCountMax=3'];
const TIME_TO_GREET = 20_000;

type Numbered<T> = T extends { readonly n: number } ? Omit<T, 'n'> : never;
type Waiting = { readonly done: (message: FromMachine) => void; readonly failed: (error: Error) => void };
export type Reply = { readonly answer: Answer; readonly browser?: string };
type FileReply = Extract<FromMachine, { readonly file: unknown }>['file'];

export class Link {
  readonly name: string;
  readonly #process: ChildProcessWithoutNullStreams;
  readonly #waiting = new Map<number, Waiting>();
  readonly #greeted: Promise<readonly string[]>;
  #last = 0;
  #complaint = '';
  #ended: string | undefined;

  constructor(name: string, command: readonly string[], onEnd: () => void = () => {}) {
    this.name = name;
    const [program = '', ...args] = withOptions(command);
    // A program of Windows started from a folder of Linux warns, and starts elsewhere.
    const cwd = program.startsWith('/mnt/') && existsSync('/mnt/c') ? '/mnt/c' : undefined;
    this.#process = spawn(program, args, { stdio: 'pipe', windowsHide: true, ...(cwd && { cwd }) });
    this.#process.on('error', (error) => this.#end(error.message));
    this.#process.on('close', () => this.#end(this.#lastWords()));
    this.#process.on('close', onEnd);
    this.#process.stdin.on('error', () => {});
    this.#process.stderr.on('data', (data: Buffer) => {
      this.#complaint = (this.#complaint + data.toString()).slice(-4000);
    });
    eachMessage(
      this.#process.stdout,
      (message) => this.#take(message),
      (why) => this.#end(why),
    );
    // Nothing else is sent before the other side has spoken. So a machine that is off never leaves a doubt whether a script
    // ran there.
    this.#greeted = this.#greet();
    this.#greeted.catch(() => {});
  }

  async browsers(): Promise<readonly string[]> {
    await this.#greeted;
    const reply = await this.#send({ browsers: true });
    return 'browsers' in reply ? reply.browsers : [];
  }

  /** Throws NotReached when nothing was sent, and Lost when it is not known what became of it. */
  async ask(place: Place, ask: Ask): Promise<Reply> {
    await this.#greeted;
    const reply = await this.#send({ place, ask }).catch((error: unknown) => {
      throw error instanceof Refused ? new Lost(error.message) : error;
    });
    if ('answer' in reply) return reply;
    throw new Lost(`${this.name} gave another kind of answer`);
  }

  async file(step: FileStep): Promise<FileReply> {
    await this.#greeted;
    const reply = await this.#send({ file: step });
    if ('file' in reply) return reply.file;
    throw new Lost(`${this.name} gave another kind of answer`);
  }

  async step(step: UpdateStep): Promise<Stepped> {
    await this.#greeted;
    const reply = await this.#send({ step });
    if ('step' in reply) return reply.step;
    throw new Lost(`${this.name} gave another kind of answer`);
  }

  async meet(
    machines: Readonly<Record<string, readonly string[]>>,
  ): Promise<readonly { readonly name: string; readonly why: string }[]> {
    await this.#greeted;
    const reply = await this.#send({ meet: machines });
    return 'met' in reply ? reply.met : [];
  }

  get open(): boolean {
    return this.#ended === undefined;
  }

  close(): void {
    this.#end('it was closed');
  }

  async #greet(): Promise<readonly string[]> {
    const late = setTimeout(() => this.#end(`no answer within ${TIME_TO_GREET / 1000} seconds`), TIME_TO_GREET);
    try {
      const reply = await this.#send({ browsers: true });
      return 'browsers' in reply ? reply.browsers : [];
    } catch (error) {
      throw new NotReached(error instanceof Error ? error.message : 'unknown');
    } finally {
      clearTimeout(late);
    }
  }

  #send(message: Numbered<ToMachine>): Promise<FromMachine> {
    return new Promise((done, failed) => {
      if (this.#ended !== undefined) return failed(new NotReached(this.#ended));
      this.#last += 1;
      this.#waiting.set(this.#last, { done, failed });
      this.#process.stdin.write(asLine({ n: this.#last, ...message }));
    });
  }

  #take(message: unknown): void {
    let reply: FromMachine;
    try {
      reply = parseFromMachine(message);
    } catch (error) {
      return this.#end(`a message could not be read: ${error instanceof Error ? error.message : 'unknown'}`);
    }
    const waiting = this.#waiting.get(reply.n);
    this.#waiting.delete(reply.n);
    if ('failed' in reply) waiting?.failed(new Refused(reply.failed));
    else waiting?.done(reply);
  }

  #end(why: string): void {
    if (this.#ended !== undefined) return;
    this.#ended = why;
    this.#process.kill();
    const waiting = [...this.#waiting.values()];
    this.#waiting.clear();
    for (const one of waiting) one.failed(new Lost(why));
  }

  #lastWords(): string {
    const said = this.#complaint.split('\n').map((line) => line.trim());
    return said.findLast((line) => line !== '') ?? 'the connection ended';
  }
}

export class Refused extends Error {}

function withOptions(command: readonly string[]): readonly string[] {
  const [program = '', ...args] = command;
  if (!/(^|[\\/])ssh(\.exe)?$/i.test(program)) return command;
  const given = args.join(' ').toLowerCase();
  const missing = SSH.filter((option) => !given.includes(option.split('=')[0]?.toLowerCase() ?? ''));
  return [program, ...missing.flatMap((option) => ['-o', option]), ...args];
}

const links = new Map<string, Link>();

export function linkTo(name: string, command: readonly string[]): Link {
  const known = links.get(name);
  if (known?.open) return known;
  const link = new Link(name, command, () => {
    if (links.get(name) === link) links.delete(name);
  });
  links.set(name, link);
  return link;
}

export function closeLinks(): void {
  for (const link of links.values()) link.close();
  links.clear();
}
