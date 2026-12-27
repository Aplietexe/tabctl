// Where tabctl keeps its things, and how files are written there. The folders are listed in ARCHITECTURE.md, "On disk".
import { randomBytes } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const home = (): string => process.env['TABCTL_HOME'] || path.join(homedir(), '.tabctl');

export const inHome = (...parts: readonly string[]): string => path.join(home(), ...parts);

const PLAIN = /^[\p{L}\p{N}_.:/-]+$/u;

/**
 * A program as it is typed into a shell. Harnesses on Windows have PowerShell or the bash that comes with Git, and a path
 * with forward slashes and without quotes is a command to both. The folder of a person can have a space, though. Then it is
 * as PowerShell wants it: a path in quotes is only text there without the `&`.
 */
export function typed(file: string, system: NodeJS.Platform = process.platform): string {
  const windows = system === 'win32';
  const plain = windows ? file.replaceAll('\\', '/') : file;
  if (PLAIN.test(plain)) return plain;
  return windows ? `& '${file.replaceAll("'", "''")}'` : `'${file.replaceAll("'", String.raw`'\''`)}'`;
}

export const command = (): string => typed(inHome('bin', process.platform === 'win32' ? 'tabctl.cmd' : 'tabctl'));

export const toolFile = (name: 'node' | 'op'): string =>
  inHome(name, process.platform === 'win32' ? `${name}.exe` : name);

export const versionFolder = (version: string): string => inHome('versions', version);

export async function currentVersion(): Promise<string | undefined> {
  const text = await readText(inHome('current'));
  return text?.trim() || undefined;
}

/** Only the person's account may look into it. On Windows a folder in the person's own one is already closed to others. */
export const privateFolder = (folder: string): Promise<unknown> => mkdir(folder, { recursive: true, mode: 0o700 });

/** What is in a file is safe from a power cut only after this. */
export async function syncFile(file: string): Promise<void> {
  // Windows wants it open for writing.
  const handle = await open(file, process.platform === 'win32' ? 'r+' : 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Names of new files are safe from a power cut only after this. Windows keeps them by itself and refuses it. */
export async function syncFolder(folder: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(folder, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * A reader sees the old file or the new one, never half of one, also after a power cut. Once this is done, it is the new
 * one. `mode` is for new files and replaced ones alike.
 */
export async function replaceFile(file: string, data: string | Uint8Array, mode = 0o600): Promise<void> {
  await privateFolder(path.dirname(file));
  const next = `${file}.${randomBytes(6).toString('hex')}.new`;
  try {
    const handle = await open(next, 'wx', mode);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameOver(next, file);
    await syncFolder(path.dirname(file));
  } catch (error) {
    await rm(next, { force: true });
    throw error;
  }
}

/** Windows refuses to move or replace a file for as long as somebody reads it, which takes a moment at most. */
export async function renameOver(from: string, to: string, ms = 1_000): Promise<void> {
  for (const end = Date.now() + ms; ;) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (Date.now() > end || !['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(error) ?? '')) throw error;
      await new Promise((later) => setTimeout(later, 25));
    }
  }
}

export const codeOf = (error: unknown): string | undefined =>
  error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined;

export async function readText(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(codeOf(error) ?? '')) return undefined;
    throw error;
  }
}

export async function readJson(file: string): Promise<unknown> {
  const text = await readText(file);
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
