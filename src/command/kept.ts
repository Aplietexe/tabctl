// Files of other programs that setup changes. Each is kept as it was, so that `tabctl setup --remove` gives it back.
import { createHash } from 'node:crypto';
import { mkdir, realpath, rm, rmdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { codeOf, inHome, readJson, readText, replaceFile } from '../shared/home.ts';
import { checked } from '../shared/reach.ts';
import { object, record, text } from '../shared/wire-in.ts';

export interface Change {
  readonly kind: string;
  readonly file: string;
  /** All of the file is ours, whatever is in it. One that nobody can read is written anew. */
  readonly ours?: true;
  /** The program takes turns with others by making this folder. */
  readonly lock?: string | undefined;
  readonly put: (now: string) => string;
  readonly take: (now: string, before: string | undefined) => string | undefined;
}

interface Kept {
  readonly copy?: string;
  /** What we wrote last. If this is still what is there, the copy can go back as it is. */
  readonly wrote: string;
  readonly made?: string;
  readonly kind?: string;
  readonly lock?: string;
}
const kept = object<{ readonly wrote: string }, { readonly [key in 'copy' | 'made' | 'kind' | 'lock']: string }>(
  { wrote: text },
  { copy: text, made: text, kind: text, lock: text },
);

const LIST = 'files.json';
const inBackup = (...parts: readonly string[]) => inHome('backup', ...parts);
const hash = (data: string): string => createHash('sha256').update(data).digest('hex');

async function all(): Promise<ReadonlyMap<string, Kept>> {
  const files = checked(record, await readJson(inBackup(LIST))) ?? {};
  const known = Object.entries(files).flatMap(([file, about]) => {
    const one = checked(kept, about);
    return one ? [[file, one] as const] : [];
  });
  return new Map(known);
}

let noting: Promise<void> = Promise.resolve();

/** One after the other: the harnesses are changed at the same time. */
function note(file: string, about: Kept | undefined): Promise<void> {
  const write = async () => {
    const others = Object.fromEntries([...(await all())].filter(([name]) => name !== file));
    const next = about ? { ...others, [file]: about } : others;
    await replaceFile(inBackup(LIST), `${JSON.stringify(next, null, 2)}\n`);
  };
  noting = noting.then(write, write);
  return noting;
}

/**
 * Whoever keeps the file elsewhere, with a link to it or to a folder around it, goes on doing so. The name is the same
 * before the file is there and after.
 */
async function real(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch {
    const folder = path.dirname(file);
    return folder === file ? file : path.join(await real(folder), path.basename(file));
  }
}

const copyName = (file: string): string => `${hash(file).slice(0, 8)}-${path.basename(file)}`;

async function without(now: string | undefined, known: Kept | undefined, change: Change): Promise<string | undefined> {
  const copy = known?.copy === undefined ? undefined : await readText(inBackup(known.copy));
  if (now === undefined || known?.wrote === hash(now)) return copy;
  const left = change.take(now, known && (copy ?? ''));
  const nothing = known && copy === undefined && left !== undefined && /^(\s|\{\s*\})*$/.test(left);
  return nothing ? undefined : left;
}

const read = (file: string, { ours }: Change): Promise<string | undefined> =>
  ours ? readText(file).catch(() => '') : readText(file);

export function put(change: Change): Promise<string | undefined> {
  return inTurn(change, async () => {
    const file = await real(change.file);
    const now = await read(file, change);
    const next = change.put(now ?? '');
    const known = (await all()).get(file);
    if (next === now && known) return undefined;
    const was = await without(now, known, change);
    const copy = copyName(file);
    if (was !== undefined) await replaceFile(inBackup(copy), was);
    const made = known?.made ?? (await mkdir(path.dirname(file), { recursive: true }));
    const { kind, lock } = change;
    const how = { kind, ...(lock !== undefined && { lock }), ...(made !== undefined && { made }) };
    await note(file, { wrote: hash(next), ...how, ...(was !== undefined && { copy }) });
    if (next === now) return undefined;
    await replaceFile(file, next, change.ours ? undefined : await modeOf(file));
    return now ?? '';
  });
}

/**
 * All that was changed, wherever that was, and the changes of today that nobody wrote down: a harness can keep its files
 * in another place now. Those in the innermost folders come first, so that a folder is empty when its turn comes.
 */
async function made(today: readonly Change[]): Promise<readonly Change[]> {
  const known = await all();
  const places = new Map(await Promise.all(today.map(async (change) => [await real(change.file), change] as const)));
  for (const [file, { kind, lock }] of known) {
    const change = today.find((one) => one.kind === kind);
    if (change) places.set(file, { ...change, file, lock });
  }
  const depth = (file: string) => known.get(file)?.made?.length ?? Number.MAX_SAFE_INTEGER;
  return [...places].toSorted(([a], [b]) => depth(b) - depth(a)).map(([, change]) => change);
}

async function copyOf(change: Change): Promise<string | undefined> {
  const copy = (await all()).get(await real(change.file))?.copy;
  return copy === undefined ? undefined : inBackup(copy);
}

async function giveBack(change: Change): Promise<void> {
  // Its folder can be gone, and waiting for a turn would make it again.
  if ((await read(await real(change.file), change)) === undefined) return;
  await inTurn(change, async () => {
    const file = await real(change.file);
    const now = await read(file, change);
    if (now === undefined) return;
    const known = (await all()).get(file);
    const next = await without(now, known, change);
    if (next === undefined) {
      await rm(file, { force: true });
      if (known?.made) await removeEmpty(path.dirname(file), known.made);
    } else if (next !== now) await replaceFile(file, next, await modeOf(file));
    await rm(inBackup(copyName(file)), { force: true });
    await note(file, undefined);
  });
}

export async function giveAllBack(today: readonly Change[]): Promise<readonly string[]> {
  const refused: string[] = [];
  for (const change of await made(today)) {
    try {
      await giveBack(change);
    } catch (error) {
      const copy = await copyOf(change);
      const why = error instanceof Error ? error.message : 'unknown';
      refused.push(`${change.file}: ${why}${copy === undefined ? '' : `. As it was before: ${copy}`}`);
    }
  }
  return refused;
}

async function removeEmpty(folder: string, outermost: string): Promise<void> {
  // Node on Windows names the folder that it made in the long form, \\?\C:\Users\…
  const long = path.toNamespacedPath;
  for (let one = folder; long(one).startsWith(long(outermost)); one = path.dirname(one)) {
    try {
      await rmdir(one);
    } catch {
      return;
    }
  }
}

const modeOf = (file: string): Promise<number> =>
  stat(file).then(
    ({ mode }) => mode & 0o777,
    () => 0o600,
  );

/** Claude Code gives up a lock that is older than this, and so do we. */
const FORGOTTEN = 10_000;

async function inTurn<T>({ lock }: Change, work: () => Promise<T>): Promise<T> {
  if (!lock) return work();
  await mkdir(path.dirname(lock), { recursive: true });
  const began = Date.now();
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if (codeOf(error) !== 'EEXIST') throw error;
      const made = await stat(lock).then(
        ({ mtimeMs }) => mtimeMs,
        () => Date.now(),
      );
      if (Date.now() - made > FORGOTTEN) await rmdir(lock).catch(() => {});
      else if (Date.now() - began > 2 * FORGOTTEN)
        throw new Error('its program is writing it all the time', { cause: error });
      else await sleep(50);
    }
  }
  try {
    return await work();
  } finally {
    await rmdir(lock).catch(() => {});
  }
}
