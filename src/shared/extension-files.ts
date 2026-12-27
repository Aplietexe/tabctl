// The extension where the browsers load it from. They know that path, so it stays the same. Its code is in a folder that is
// named after what is in it (scripts/release/build-extension.ts), and only the manifest says which one counts. So the two versions
// can be there side by side, and one small file decides.
import { createHash } from 'node:crypto';
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { inHome, replaceFile } from './home.ts';

export async function filesIn(folder: string): Promise<readonly string[]> {
  const all = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  return all
    .filter((one) => one.isFile())
    .map((one) => path.relative(folder, path.join(one.parentPath, one.name)))
    .toSorted();
}

const sha256 = (data: Buffer): string => createHash('sha256').update(data).digest('hex');

const hashes = async (folder: string, files: readonly string[]): Promise<string> =>
  JSON.stringify(await Promise.all(files.map(async (file) => [file, sha256(await readFile(path.join(folder, file)))])));

export async function sameFiles(a: string, b: string): Promise<boolean> {
  const [first, second] = await Promise.all([a, b].map(async (one) => hashes(one, await filesIn(one))));
  return first === second;
}

export async function replaceIfOther(file: string, data: Buffer, mode = 0o600): Promise<void> {
  const now = await readFile(file).catch(() => undefined);
  if (!now?.equals(data) || !(await allows(file, mode))) await replaceFile(file, data, mode);
}

/** Only what the person may do counts: the rest is theirs to decide. Windows has nothing like it. */
async function allows(file: string, mode: number): Promise<boolean> {
  const wanted = mode & 0o700;
  return process.platform === 'win32' || ((await stat(file)).mode & wanted) === wanted;
}

const MANIFEST = 'manifest.json';

async function manifest(folder: string): Promise<string | undefined> {
  const text = await readFile(path.join(folder, MANIFEST), 'utf8').catch(() => undefined);
  return text?.replace(/"version": *"[^"]*"/, '');
}

export const codeFolder = (words: string): string | undefined => /"service_worker": *"([^"]+)\//.exec(words)?.[1];

export const codeInPlace = async (): Promise<string | undefined> =>
  codeFolder((await manifest(inHome('extension'))) ?? '');

export async function sameExtension(release: string): Promise<boolean> {
  const [from, to] = [path.join(release, 'extension'), inHome('extension')];
  const files = (await filesIn(from)).filter((file) => file !== MANIFEST);
  const there = await hashes(to, files).catch(() => undefined);
  return (await manifest(from)) === (await manifest(to)) && (await hashes(from, files)) === there;
}

/** `ready` is called right before the manifest is replaced, and stops everything if it throws. */
export async function placeExtension(release: string, ready: () => void = () => {}): Promise<void> {
  const from = path.join(release, 'extension');
  const to = inHome('extension');
  const files = (await filesIn(from)).filter((name) => name !== MANIFEST);
  // The browsers still run this until they load the new one.
  const old = await codeInPlace();
  for (const file of files) await replaceIfOther(path.join(to, file), await readFile(path.join(from, file)), 0o644);
  ready();
  await replaceIfOther(path.join(to, MANIFEST), await readFile(path.join(from, MANIFEST)), 0o644);
  const isUsed = (file: string) =>
    file === MANIFEST || files.includes(file) || (old !== undefined && file.startsWith(old + path.sep));
  for (const file of await filesIn(to)) if (!isUsed(file)) await rm(path.join(to, file), { force: true });
}
