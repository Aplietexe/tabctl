// What the browser starts in tests instead of the program, which the test itself is then: node gate.ts <gate.json>
// Beside a program that the browser starts itself: node gate.ts <gate.json> <pipe to it> <pipe from it>. A program looks at
// what started it to know its browser again.
//
// It passes every message on in both directions, writes each into a log, and does with some of them what a test orders:
// hold, drop or delay them, or cut the line. The product has no code for this.
import { appendFileSync, createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import type { Readable, Writable } from 'node:stream';
import { createInterface } from 'node:readline';
import { Frames, frame } from '../../src/program/framing.ts';
import type { ToExtension, ToProgram } from '../../src/shared/channel.ts';

export interface GateConfig {
  /** Where the test listens for gates. */
  readonly port: number;
  readonly log: string;
}

/** `gate`: one for each program that the browser starts. */
export type Entry = { readonly t: number; readonly gate: number } & (
  | { readonly to: 'program'; readonly message: ToProgram }
  | { readonly to: 'extension'; readonly message: ToExtension }
);

/** Every field that is there has to fit. `op`: a request and its reply. `event`, `method`: of an event, or a command. */
export interface Match {
  readonly to?: Entry['to'];
  readonly op?: string;
  readonly event?: string;
  readonly method?: string;
  /** What the mouse or a key does. */
  readonly type?: string;
  readonly tab?: number;
}
export type Rule = { readonly rule: number; readonly match: Match; readonly times?: number } & (
  | { readonly does: 'hold' | 'drop' | 'cut' }
  | { readonly does: 'delay'; readonly ms: number }
);
export type Order = Rule | { readonly release: number };
/** What a gate tells the test: a rule is in force, or a message fitted it. */
export type Notice = { readonly inForce: number } | { readonly rule: number; readonly message: Entry['message'] };

const config: GateConfig = JSON.parse(readFileSync(process.argv[2] ?? '', 'utf8'));
const rules: { rule: Rule; left: number; held: (() => void)[] }[] = [];
const asked = new Map<number, Match>();

/** What a message is about. A reply is about what was asked. */
function about(entry: Entry): Match {
  const { message } = entry;
  if (entry.to === 'extension') {
    if (!('op' in entry.message)) return { to: entry.to };
    const { id, op, give } = entry.message;
    const { tab, method, params } = give as Match & { readonly params?: Match };
    const match = Object.fromEntries(
      Object.entries({ op, tab, method, type: params?.type }).filter(([, value]) => value !== undefined),
    );
    asked.set(id, match);
    return { to: entry.to, ...match };
  }
  if ('reply' in message) return { to: 'program', ...asked.get(message.reply) };
  if (!('is' in message)) return { to: 'program' };
  const { on, ...more } = message.is;
  return { to: 'program', event: on, ...(more as Match) };
}
const fits = (match: Match, what: Match): boolean =>
  (Object.keys(match) as (keyof Match)[]).every((key) => match[key] === what[key]);

function pass(entry: Entry, on: () => void): void {
  appendFileSync(config.log, `${JSON.stringify(entry)}\n`);
  const what = about(entry);
  const caught = rules.find(({ rule, left }) => left > 0 && fits(rule.match, what));
  if (!caught) return on();
  caught.left--;
  const { rule } = caught;
  notice({ rule: rule.rule, message: entry.message });
  if (rule.does === 'hold') caught.held.push(on);
  else if (rule.does === 'delay') setTimeout(on, rule.ms);
  else if (rule.does === 'cut') process.exit(1);
}

function connect(input: Readable, output: Writable): void {
  const both = [
    ['program', process.stdin, output],
    ['extension', input, process.stdout],
  ] as const;
  for (const [to, from, on] of both) {
    const frames = new Frames();
    from.on('data', (piece: Buffer) => {
      for (const text of frames.push(piece))
        pass({ t: Date.now(), gate: process.pid, to, message: JSON.parse(text) } as Entry, () => on.write(frame(text)));
    });
    from.on('end', () => process.exit(0));
    from.on('error', () => process.exit(1));
  }
}

/** Without a delay: small messages would otherwise wait up to 40 ms for more. */
const toTest = (): Socket => createConnection({ port: config.port, host: '127.0.0.1', noDelay: true });

const test = toTest();
const notice = (what: Notice): void => void test.write(`${JSON.stringify(what)}\n`);
test.on('error', () => process.exit(1));
test.write(`${JSON.stringify({ gate: process.pid })}\n`);
createInterface(test).on('line', (line) => {
  const order: Order = JSON.parse(line);
  if ('release' in order) {
    const at = rules.findIndex(({ rule }) => rule.rule === order.release);
    for (const { held } of rules.splice(at, at < 0 ? 0 : 1)) for (const on of held) on();
  } else {
    rules.push({ rule: order, left: order.times ?? Infinity, held: [] });
    notice({ inForce: order.rule });
  }
});

const [, , , toProgram, fromProgram] = process.argv;
if (toProgram && fromProgram) connect(createReadStream(fromProgram), createWriteStream(toProgram));
else {
  const line = toTest();
  line.write(`${JSON.stringify({ program: process.pid })}\n`);
  connect(line, line);
}
