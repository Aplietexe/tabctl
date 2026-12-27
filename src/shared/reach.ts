// How to reach the programs that run on this machine. Each writes run/<profile>.json with its port and key. The key keeps
// web pages out: they can reach a local port, but not read the file.
import { randomBytes } from 'node:crypto';
import { readdir, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { inHome, readJson, replaceFile } from './home.ts';
import type { BrowserKind, ProfileId } from './names.ts';
import { browserKind, number, object, parseAnswer, text } from './wire-in.ts';
import type { Check } from './wire-in.ts';
import type { Answer, Ask } from './wire.ts';

export interface Run {
  readonly pid: number;
  /** A number that belongs to another process by now began at another time. */
  readonly began: number;
}

export interface Running extends Run {
  readonly port: number;
  readonly key: string;
  readonly browser: BrowserKind;
  readonly profile: ProfileId;
  readonly version: string;
  readonly browserRun?: Run;
}

export const profileId: Check<ProfileId> = (value) => {
  const id = text(value);
  if (!/^[\w-]{1,80}$/.test(id)) throw new Error('not a profile');
  return id as ProfileId;
};

const run = object<Run>({ pid: number, began: number });
const running = object<Omit<Running, 'browserRun'>, { readonly browserRun: Run }>(
  {
    pid: number,
    began: number,
    port: number,
    key: text,
    browser: browserKind,
    profile: profileId,
    version: text,
  },
  { browserRun: run },
);

export const newKey = (): string => randomBytes(32).toString('base64url');

const runFile = (profile: ProfileId): string => inHome('run', `${profile}.json`);

export const announce = (program: Running): Promise<void> =>
  replaceFile(runFile(program.profile), JSON.stringify(program));

/** When a program ends with its browser. One that another program is about to follow leaves its file. */
export async function withdraw(profile: ProfileId, key: string): Promise<void> {
  if ((await announced(profile))?.key === key) await rm(runFile(profile), { force: true });
}

export async function announced(profile: ProfileId): Promise<Running | undefined> {
  return checked(running, await readJson(runFile(profile)));
}

/** Left-over files stay where they are: a new program may be writing the next one at this moment. */
export async function allAnnounced(): Promise<readonly Running[]> {
  const files = await namesIn(inHome('run'));
  const found = await Promise.all(files.map((file) => readJson(inHome('run', file))));
  return found.flatMap((value) => checked(running, value) ?? []);
}

export async function namesIn(folder: string): Promise<readonly string[]> {
  try {
    return (await readdir(folder)).filter((name) => path.extname(name) === '.json');
  } catch {
    return [];
  }
}

export function checked<T>(check: Check<T>, value: unknown): T | undefined {
  try {
    return check(value);
  } catch {
    return undefined;
  }
}

/** Whether something listens there. A program that a script keeps busy still counts. */
export const listens = (program: Running): Promise<boolean> =>
  new Promise((done) => {
    const socket = net.connect(program.port, '127.0.0.1');
    socket.once('connect', () => done(true)).once('error', () => done(false));
    socket.once('connect', () => socket.destroy());
  });

export class NotReached extends Error {}
/** The request was sent, and whether it was carried out is not known. */
export class Lost extends Error {}

/** What a program says before it is given a request. Another program on a port of old does not. */
export const GREETING = 'tabctl';
export const LONGEST_LINE = 256 * 1024 * 1024;

export function talk(program: Running, ask: Ask): Promise<Answer> {
  return new Promise((done, failed) => {
    const socket = net.connect(program.port, '127.0.0.1');
    let sent = false;
    const chunks: Buffer[] = [];
    const lost = (why: string) => {
      const reason = `The connection to the browser broke: ${why}`;
      failed(sent ? new Lost(reason) : new NotReached(reason));
      socket.destroy();
    };
    socket.on('connect', () => socket.write(`${program.key}\n`));
    socket.on('data', (chunk: Buffer) => {
      const end = chunk.indexOf(10);
      chunks.push(end < 0 ? chunk : chunk.subarray(0, end));
      if (end < 0) return;
      const line = Buffer.concat(chunks.splice(0)).toString();
      if (!sent) {
        if (line !== GREETING) return lost('another program answered');
        sent = true;
        socket.write(`${JSON.stringify(ask)}\n`);
        return;
      }
      try {
        done(parseAnswer(JSON.parse(line)));
      } catch (error) {
        lost(error instanceof Error ? error.message : 'the answer was not whole');
      }
      socket.destroy();
    });
    socket.on('error', (error) => lost(error.message));
    socket.on('close', () => lost('it ended without an answer'));
  });
}
