// The test's end of the gate (gate.ts): gives it orders, and is the program itself if that is not there.
import { once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { SLOW } from './patience.ts';
import type { Entry, GateConfig, Match, Notice, Rule } from './gate.ts';

type Does = Rule extends infer R ? (R extends Rule ? Omit<R, 'rule' | 'match'> : never) : never;

export interface Held {
  /** The first message that fitted. */
  readonly caught: Promise<Entry['message']>;
  /** Lets go what was held, in order, and ends the rule. */
  release(): void;
}

export interface Host {
  /** A program was started: its end of the pipe. Each only once, in order. */
  program(): Promise<Socket>;
  /** The process that the browser started last. */
  readonly pid: number;
  /** In force once it resolves, also for a gate that is started later. */
  when(match: Match, does: Does): Promise<Held>;
  /** Everything that passed so far. */
  log(): Entry[];
  close(): void;
}

/** `path`: where the browser's wrapper script looks for the gate's orders. */
export async function startHost(path: string, log: string, lateAtMost?: number): Promise<Host> {
  const programs: Socket[] = [];
  const asking: ((socket: Socket) => void)[] = [];
  interface Known {
    readonly rule: Rule;
    caught(message: Entry['message']): void;
    inForce(): void;
  }
  const rules = new Map<number, Known>();
  let gate: Socket | null = null;
  let pid = 0;
  let count = 0;

  const server = createServer({ noDelay: true }, (socket) => {
    socket.on('error', () => {});
    // The first line says who it is. A program's bytes may come right behind it.
    const first = (piece: Buffer): void => {
      const end = piece.indexOf(10);
      const who = JSON.parse(piece.toString('utf8', 0, end)) as { gate?: number; program?: number };
      socket.pause();
      if (end + 1 < piece.length) socket.unshift(piece.subarray(end + 1));
      if (who.gate === undefined) {
        const next = asking.shift();
        if (next) next(socket);
        else programs.push(socket);
        return;
      }
      gate = socket;
      pid = who.gate;
      for (const { rule } of rules.values()) socket.write(`${JSON.stringify(rule)}\n`);
      let rest = '';
      socket.on('data', (text: Buffer) => {
        const lines = (rest + text.toString()).split('\n');
        rest = lines.pop() ?? '';
        for (const line of lines) {
          const notice = JSON.parse(line) as Notice;
          if ('inForce' in notice) rules.get(notice.inForce)?.inForce();
          else rules.get(notice.rule)?.caught(notice.message);
        }
      });
      // a listener alone does not undo the pause
      socket.resume();
    };
    socket.once('data', first);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (typeof address !== 'object' || !address) throw Error('No port.');
  const config: GateConfig = { port: address.port, log, ...(SLOW !== undefined && { slow: SLOW, lateAtMost }) };
  writeFileSync(path, JSON.stringify(config));

  return {
    get pid() {
      return pid;
    },
    program: () => {
      const socket = programs.shift();
      return socket ? Promise.resolve(socket) : new Promise((done) => asking.push(done));
    },
    when: async (match, does) => {
      const id = ++count;
      const rule = { rule: id, match, ...does } as Rule;
      const caught = Promise.withResolvers<Entry['message']>();
      const inForce = Promise.withResolvers<void>();
      rules.set(id, { rule, caught: caught.resolve, inForce: inForce.resolve });
      if (gate) {
        gate.write(`${JSON.stringify(rule)}\n`);
        await inForce.promise;
      }
      const release = (): void => {
        rules.delete(id);
        gate?.write(`${JSON.stringify({ release: id })}\n`);
      };
      return { caught: caught.promise, release };
    },
    log: () =>
      existsSync(log)
        ? readFileSync(log, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line) as Entry)
        : [],
    close: () => {
      server.close();
      gate?.destroy();
    },
  };
}
