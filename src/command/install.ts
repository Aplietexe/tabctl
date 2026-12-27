// A version of tabctl installs itself: the code of the new version runs here, never that of the one before it. So what is
// on disk can change from one version to the next.
import { cp, readdir, readFile, rename, rm, stat, utimes } from 'node:fs/promises';
import path from 'node:path';
import { isThere } from '../os/host-file.ts';
import {
  currentVersion,
  home,
  inHome,
  privateFolder,
  renameOver,
  syncFile,
  syncFolder,
  versionFolder,
} from '../shared/home.ts';
import { allAnnounced } from '../shared/reach.ts';
import { VERSION } from '../shared/version.ts';
import { filesIn, placeExtension, replaceIfOther, sameExtension, sameFiles } from '../shared/extension-files.ts';
import { launchers } from './launchers.ts';
import { forgetTools, placeTools, prepareTools } from './tools.ts';

/** The release this file is in. */
export const RELEASE = path.resolve(import.meta.dirname, '../..');

/** Puts this release and what it needs next to the ones that are there. What runs notices nothing. */
export async function prepare(): Promise<void> {
  if (!(await isThere(path.join(RELEASE, 'extension', 'manifest.json'))))
    throw new Error(`${RELEASE} is not a release of tabctl`);
  await privateFolder(home());
  await Promise.all([putVersion(), prepareTools()]);
}

/** A version has its name only once all of it is safe on disk, so there is never half of one. */
async function putVersion(): Promise<void> {
  const to = versionFolder(VERSION);
  if (to === RELEASE) return;
  if (await isThere(to)) {
    const now = new Date();
    await utimes(to, now, now);
    return repair(to);
  }
  await privateFolder(inHome('versions'));
  const beside = inHome('versions', `.new-${process.pid}`);
  await rm(beside, { recursive: true, force: true });
  await cp(RELEASE, beside, { recursive: true });
  await syncAll(beside);
  await renameOver(beside, to).catch(async (error: unknown) => {
    if (!(await isThere(to))) throw error;
    // Another update brought the same version at this moment.
    await rm(beside, { recursive: true, force: true });
    await repair(to);
  });
  await syncFolder(inHome('versions'));
}

/** It can be the one in use, so its files are replaced one by one, and at no moment is it gone. */
async function repair(to: string): Promise<void> {
  // Some may be there and not be readable.
  if (await sameFiles(RELEASE, to).catch(() => false)) return;
  const files = await filesIn(RELEASE);
  for (const file of files) {
    const from = path.join(RELEASE, file);
    await replaceIfOther(path.join(to, file), await readFile(from), (await stat(from)).mode & 0o777);
  }
  for (const file of await filesIn(to)) if (!files.includes(file)) await rm(path.join(to, file), { force: true });
}

async function syncAll(folder: string): Promise<void> {
  const all = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = all.filter((one) => one.isFile()).map((one) => path.join(one.parentPath, one.name));
  const workers = Array.from({ length: 16 }, async () => {
    for (let file = files.pop(); file !== undefined; file = files.pop()) await syncFile(file);
  });
  await Promise.all(workers);
  for (const one of all) if (one.isDirectory()) await syncFolder(path.join(one.parentPath, one.name));
  await syncFolder(folder);
}

/**
 * Makes this version the one in use. The file `current` comes last, and the one that tells browsers which extension to load
 * right before it. `until`: after that nothing is changed any more, because the programs go on with the version before.
 *
 * The version before this one calls it, so versions agree on this for good: `until` may be missing, and a version that ends
 * the programs itself has to be told whether their browsers load another extension now.
 */
export async function takeOver(until = Infinity): Promise<{ readonly extensionChanged: boolean }> {
  const before = await currentVersion();
  const extensionChanged = !(await sameExtension(RELEASE));
  await placeTools();
  await replaceIfOther(inHome('connector', 'mcp.ts'), await readFile(path.join(RELEASE, 'src/connector/mcp.ts')));
  for (const [name, text] of Object.entries(launchers())) await replaceIfOther(inHome('bin', name), text, 0o755);
  await placeExtension(RELEASE, () => {
    if (Date.now() >= until) throw new Error('it took too long to put the new files in place');
  });
  await replaceIfOther(inHome('current'), Buffer.from(`${VERSION}\n`));
  await forgetVersions(before);
  await forgetTools();
  return { extensionChanged };
}

/** Another update may be about to use a folder that is younger than this. */
const LEFT_BEHIND = 3600_000;

/** Calls that still run may use the version before this one, and a browser that did not follow runs an older one. */
async function forgetVersions(before: string | undefined): Promise<void> {
  const keep = [VERSION, before, path.basename(RELEASE), ...(await allAnnounced()).map(({ version }) => version)];
  for (const name of await readdir(inHome('versions'))) {
    if (keep.includes(name)) continue;
    const folder = inHome('versions', name);
    const age = Date.now() - (await stat(folder).then(({ mtimeMs }) => mtimeMs, Date.now));
    if (!name.startsWith('.gone-') && age < LEFT_BEHIND) continue;
    // Whole or not at all. Windows refuses this while something in it is open.
    const gone = inHome('versions', `.gone-${process.pid}-${name.replace(/^\.+/, '')}`);
    const done = await rename(folder, gone).then(
      () => true,
      () => false,
    );
    if (done) await rm(gone, { recursive: true, force: true }).catch(() => {});
  }
}
