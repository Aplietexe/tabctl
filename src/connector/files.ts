// Files between two machines, in pieces over the connection that is already open. Each piece is a request of its own, and
// only a few are on their way at once, so other calls pass in between. A file counts only when size and hash agree.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readdir, rm, rmdir, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { codeOf, inHome, privateFolder, renameOver } from '../shared/home.ts';
import { Lost, NotReached } from '../shared/reach.ts';
import type { FileStep } from '../shared/wire.ts';
import type { Link } from './link.ts';

const PIECE = 128 * 1024;
const AT_ONCE = 8;

async function hashOf(file: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const piece of createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(piece as Buffer);
  return hash.digest('hex');
}

async function whole(file: string, size: number, sha256: string | undefined): Promise<boolean> {
  const info = await lstat(file);
  return info.isFile() && info.size === size && (await hashOf(file)) === sha256;
}

async function few(count: number, work: (index: number) => Promise<void>): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < count && !failed) {
      const index = next;
      next += 1;
      await work(index).catch((error: unknown) => {
        failed = true;
        throw error;
      });
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, count) }, worker));
}

/** A broken connection is opened again once, and what was being copied starts from the beginning. */
async function twice<T>(link: () => Link, work: (link: Link, again: boolean) => Promise<T>): Promise<T> {
  try {
    return await work(link(), false);
  } catch (error) {
    if (!(error instanceof Lost || error instanceof NotReached)) throw error;
    return work(link(), true);
  }
}

interface Coming {
  readonly file: string;
  readonly handle: FileHandle;
}

const UNFINISHED = '.tabctl.part';
/** A script may bring a file with such an end. */
const isUnfinished = (name: string): boolean => /^\.[\da-f-]{36}\.tabctl\.part$/.test(name);

/** Beside where it goes, so that the last step is one, and under a name that no other file has. */
async function begin(folder: string): Promise<Coming> {
  const file = path.join(folder, `.${randomUUID()}${UNFINISHED}`);
  return { file, handle: await open(file, 'wx', 0o600) };
}

async function giveUp({ file, handle }: Coming): Promise<void> {
  await handle.close();
  await rm(file, { force: true });
}

/** It gets its name, or another one if that is taken. Gives back its path. If it is not whole, nothing of it stays. */
async function finish(coming: Coming, name: string, size: number, sha256: string | undefined): Promise<string> {
  const { file, handle } = coming;
  try {
    await handle.close();
    if (!(await whole(file, size, sha256))) throw new Error('it changed while it was copied, or did not arrive whole');
    const to = await freeName(name);
    try {
      await renameOver(file, to);
    } catch (error) {
      await rm(to, { force: true });
      throw error;
    }
    return to;
  } catch (error) {
    await giveUp(coming);
    throw error;
  }
}

export async function sendAll(link: () => Link, files: readonly string[], job: string): Promise<readonly string[]> {
  const there: string[] = [];
  for (const [i, file] of files.entries()) {
    // What the first try left there may still be written to, and must not get into a folder that a script is given.
    const folder = (again: boolean) => `${job}/${i}${again ? '-again' : ''}`;
    there.push(await twice(link, (now, again) => sendOne(now, file, `${folder(again)}/${path.basename(file)}`)));
  }
  return there;
}

async function sendOne(link: Link, from: string, name: string): Promise<string> {
  if ((await stat(from)).isDirectory()) {
    const { path: folder } = await link.file({ do: 'begin', name: `${name}/` });
    for (const entry of await readdir(from)) await sendOne(link, path.join(from, entry), `${name}/${entry}`);
    return folder ?? '';
  }
  const { path: to = '' } = await link.file({ do: 'begin', name });
  const { size } = await stat(from);
  const sha256 = await hashOf(from);
  const handle = await open(from);
  try {
    await few(Math.ceil(size / PIECE), async (index) => {
      const at = index * PIECE;
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(PIECE), 0, PIECE, at);
      await link.file({ do: 'chunk', path: to, at, base64: buffer.toString('base64', 0, bytesRead) });
    });
  } finally {
    await handle.close();
  }
  const { path: there = to } = await link.file({ do: 'end', path: to, size, sha256 });
  return there;
}

const fetching = new Map<string, Promise<string>>();
const delivered = new Map<string, string>();

/** The same job can be read again, or by several readers at once. Only share this particular file. */
export function fetchOne(link: () => Link, from: string, folder: string): Promise<string> {
  const key = JSON.stringify([link().name, folder, from]);
  const active = fetching.get(key);
  if (active) return active;
  const work = fetchFile(link, from, folder, key).finally(() => fetching.delete(key));
  fetching.set(key, work);
  return work;
}

async function fetchFile(link: () => Link, from: string, folder: string, key: string): Promise<string> {
  const [name = 'file'] = from.split(/[\\/]/).slice(-1);
  await privateFolder(folder);
  return twice(link, async (now) => {
    const { size = -1, sha256 } = await now.file({ do: 'stat', path: from });
    const here = delivered.get(key);
    if (here && (await whole(here, size, sha256).catch(() => false))) return here;
    const coming = await begin(folder);
    try {
      await few(Math.ceil(size / PIECE), async (index) => {
        const at = index * PIECE;
        const { base64 = '' } = await now.file({ do: 'read', path: from, at, length: PIECE });
        await coming.handle.write(Buffer.from(base64, 'base64'), 0, undefined, at);
      });
    } catch (error) {
      await giveUp(coming);
      throw error;
    }
    const file = await finish(coming, path.join(folder, allowedName(name)), size, sha256);
    if (!here) setTimeout(() => delivered.delete(key), A_DAY).unref();
    delivered.set(key, file);
    return file;
  });
}

export async function freeName(file: string): Promise<string> {
  const { dir, name, ext } = path.parse(file);
  for (let i = 1; ; i += 1) {
    const next = i === 1 ? file : path.join(dir, `${name} (${i})${ext}`);
    // Taken at once, so that two files that arrive together do not get the same name.
    try {
      await (await open(next, 'wx', 0o600)).close();
      return next;
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error;
    }
  }
}

/** Windows refuses some characters and names that others allow. Nowhere may a name lead out of its folder. */
function allowedName(name: string): string {
  if (/^\.{0,2}$/.test(name)) return 'file';
  if (process.platform !== 'win32') return name;
  const plain = name.replace(/[<>:"|?*\\/\p{Cc}]/gu, '_').replace(/[. ]+$/, '_');
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(plain) ? `_${plain}` : plain;
}

const A_DAY = 24 * 3600_000;

const isOld = (file: string): Promise<boolean> =>
  stat(file).then(
    ({ mtimeMs }) => Date.now() - mtimeMs > A_DAY,
    () => false,
  );

/**
 * What tabctl made for itself on this machine goes after a day: the whole of long answers, and copies of what agents on
 * other machines gave to scripts here. So does what is left of a copy whose program was ended. What scripts brought is not
 * touched, and that can be a file called `given`.
 */
export async function forgetOwn(): Promise<void> {
  for (const job of await readdir(inHome('answers')).catch(() => []))
    if (await isOld(inHome('answers', job))) await rm(inHome('answers', job), { recursive: true, force: true });
  for (const job of await readdir(inHome('files')).catch(() => [])) {
    const all = await readdir(inHome('files', job), { withFileTypes: true }).catch(() => []);
    const ours = all.filter((one) => (one.isDirectory() ? one.name === 'given' : isUnfinished(one.name)));
    for (const { name } of ours)
      if (await isOld(inHome('files', job, name)))
        await rm(inHome('files', job, name), { recursive: true, force: true });
    if (ours.length) await rmdir(inHome('files', job)).catch(() => {});
  }
}

export class Incoming {
  readonly #coming = new Map<string, Coming>();

  async take(step: FileStep): Promise<{ path?: string; base64?: string; size?: number; sha256?: string }> {
    switch (step.do) {
      case 'begin':
        return { path: await this.#begin(step.name) };
      case 'chunk':
        await this.#begun(step.path).handle.write(Buffer.from(step.base64, 'base64'), 0, undefined, step.at);
        return {};
      case 'end': {
        const coming = this.#begun(step.path);
        this.#coming.delete(step.path);
        return { path: await finish(coming, step.path, step.size, step.sha256) };
      }
      case 'stat': {
        const { size } = await stat(step.path);
        return { size, sha256: await hashOf(step.path) };
      }
      case 'read': {
        const handle = await open(step.path);
        try {
          const { buffer, bytesRead } = await handle.read(Buffer.alloc(step.length), 0, step.length, step.at);
          return { base64: buffer.toString('base64', 0, bytesRead) };
        } finally {
          await handle.close();
        }
      }
    }
  }

  async #begin(name: string): Promise<string> {
    const [job = '', ...parts] = name.split('/');
    const folder = parts.at(-1) === '';
    const inside = folder ? parts.slice(0, -1) : parts;
    if (!inside.length || ![job, ...inside].every((one) => one !== '' && one !== '.' && one !== '..'))
      throw new Error('not a name for a file');
    const file = inHome('files', allowedName(job), 'given', ...inside.map(allowedName));
    await mkdir(folder ? file : path.dirname(file), { recursive: true, mode: 0o700 });
    if (folder) return file;
    const before = this.#coming.get(file);
    if (before) await giveUp(before);
    this.#coming.set(file, await begin(path.dirname(file)));
    return file;
  }

  #begun(file: string): Coming {
    const coming = this.#coming.get(file);
    if (!coming) throw new Error('this file was not begun here');
    return coming;
  }
}
