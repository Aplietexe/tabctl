// Copies that are either whole or not there.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { codeOf } from '../../shared/home.ts';

/** Windows refuses a file for as long as something else has it open. After a download that is mostly the virus scanner. */
const HELD = { tries: 20, everyMs: 250 };

export interface Whole {
  readonly size: number;
  readonly sha256: string;
}

/** Fails if there is a file at `to` already. If it fails for another reason or is called off, there is none. */
export async function copyWhole(from: string, to: string, signal: AbortSignal, size?: number): Promise<Whole> {
  await free(from, signal);
  const before = await stat(from);
  const target = await open(to, 'wx', 0o600);
  try {
    let read = 0;
    let sha256: string;
    try {
      sha256 = await hashOf(from, signal, async (piece) => {
        await target.appendFile(piece);
        read += piece.length;
      });
    } finally {
      await target.close();
    }
    const after = await stat(from);
    if (after.size !== read || after.mtimeMs !== before.mtimeMs) throw Error('it changed while it was copied');
    if (size !== undefined && size !== read) throw Error(`the browser saved ${size} bytes, and it has ${read} now`);
    if ((await hashOf(to, signal)) !== sha256) throw Error('the copy was not the same');
    return { size: read, sha256 };
  } catch (error) {
    await rm(to, { force: true });
    throw error;
  }
}

async function hashOf(file: string, signal: AbortSignal, each?: (piece: Buffer) => Promise<void>): Promise<string> {
  const hash = createHash('sha256');
  for await (const piece of createReadStream(file, { highWaterMark: 1024 * 1024, signal }) as AsyncIterable<Buffer>) {
    hash.update(piece);
    await each?.(piece);
  }
  return hash.digest('hex');
}

async function free(file: string, signal: AbortSignal): Promise<void> {
  for (let tries = 1; ; tries += 1)
    try {
      return await (await open(file)).close();
    } catch (error) {
      if (tries === HELD.tries || !['EBUSY', 'EPERM', 'EACCES'].includes(codeOf(error) ?? '')) throw error;
      await sleep(HELD.everyMs, undefined, { signal });
    }
}

const WORDS: Readonly<Record<string, string>> = {
  ENOSPC: "the disk of the browser's computer is full",
  EDQUOT: "the disk of the browser's computer is full",
  ENOENT: 'it is not where it was any more',
  EACCES: 'the system does not let tabctl read or write it',
  EPERM: 'the system does not let tabctl read or write it',
  EBUSY: 'another program keeps it open',
};
export const whyNot = (error: unknown): string =>
  WORDS[codeOf(error) ?? ''] ?? (error instanceof Error ? error.message : String(error));
