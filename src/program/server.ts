// The program's local port. Any web page can send something to a local port, as a form or through a name that leads to this
// machine. It gets nothing, not even an error: whoever does not start with the key is cut off without a word.
import { timingSafeEqual } from 'node:crypto';
import net from 'node:net';
import { write } from '../shared/answer.ts';
import { say } from '../shared/facts.ts';
import { GREETING, LONGEST_LINE } from '../shared/reach.ts';
import { parseAsk } from '../shared/wire-in.ts';
import type { Answer, Ask } from '../shared/wire.ts';

export interface Server {
  readonly port: number;
  /** Takes no more requests. Those that came still get their answer. */
  close(): Promise<void>;
}

const LONGEST_KEY = 200;
const TIME_FOR_KEY = 10_000;

export async function serve(
  key: string,
  version: string,
  handle: (ask: Ask) => Promise<Answer>,
  log: (what: string) => void,
): Promise<Server> {
  const server = net.createServer((socket) => {
    let waitsFor: 'key' | 'request' | 'answer' = 'key';
    let size = 0;
    let chunks: Buffer[] = [];
    // Whoever asked may be gone before the answer. What was started goes on.
    socket.on('error', () => socket.destroy());
    const tooLate = setTimeout(() => socket.destroy(), TIME_FOR_KEY);
    socket.on('close', () => clearTimeout(tooLate));

    const take = (line: Buffer) => {
      if (waitsFor === 'key') {
        if (!same(line, key)) return void socket.destroy();
        clearTimeout(tooLate);
        waitsFor = 'request';
        socket.write(`${GREETING}\n`);
        return;
      }
      waitsFor = 'answer';
      answerTo(line.toString(), version, handle).then(
        (answer) => socket.end(`${JSON.stringify(answer)}\n`),
        (error: unknown) => {
          log(`a request failed: ${error instanceof Error ? (error.stack ?? error.message) : 'unknown'}`);
          socket.destroy();
        },
      );
    };
    socket.on('data', (data: Buffer) => {
      let rest = data;
      while (rest.length && waitsFor !== 'answer' && !socket.destroyed) {
        const end = rest.indexOf(10);
        const piece = end < 0 ? rest : rest.subarray(0, end);
        size += piece.length;
        if (size > (waitsFor === 'key' ? LONGEST_KEY : LONGEST_LINE)) return void socket.destroy();
        chunks.push(piece);
        if (end < 0) return;
        rest = rest.subarray(end + 1);
        const line = Buffer.concat(chunks);
        chunks = [];
        size = 0;
        take(line);
      }
    });
  });
  await new Promise<void>((ready, failed) => {
    server.once('error', failed);
    server.listen(0, '127.0.0.1', ready);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no local port');
  return { port: address.port, close: () => new Promise((closed) => server.close(() => closed())) };
}

async function answerTo(line: string, version: string, handle: (ask: Ask) => Promise<Answer>): Promise<Answer> {
  let ask: Ask;
  try {
    ask = parseAsk(JSON.parse(line));
  } catch (error) {
    const why = `version ${version} does not know this request: ${error instanceof Error ? error.message : 'unknown'}`;
    return { ok: false, version, parts: write(say({ about: 'call', is: 'failed', error: why }), (text) => text) };
  }
  // The machines switch one after the other. Whoever is ahead or behind waits a moment and sends it again.
  if (ask.ask === 'run' && ask.version !== version) return { ok: false, version, again: 'updating', parts: [] };
  return handle(ask);
}

const same = (given: Buffer, key: string): boolean => {
  const right = Buffer.from(key);
  return given.length === right.length && timingSafeEqual(given, right);
};
