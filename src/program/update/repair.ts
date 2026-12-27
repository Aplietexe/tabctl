// The files of the extension are in one place for all versions. If the computer loses power while an update puts them there,
// the browser starts with the ones of the new version and the program of the old one. The program that is in use puts that
// right when it starts, and so does a person's change to these files. It also has the browser load the new ones if the
// program that was to order that was killed first.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Json } from '../../shared/channel.ts';
import { codeFolder, codeInPlace, placeExtension, sameExtension } from '../../shared/extension-files.ts';
import { currentVersion, versionFolder } from '../../shared/home.ts';
import { VERSION } from '../../shared/version.ts';
import type { Browser } from '../browser.ts';

const RELEASE = path.resolve(import.meta.dirname, '../../..');
export function isInstalled(): boolean {
  try {
    // The person's folder, or ours in it, can be a link to another disk.
    return realpathSync.native(RELEASE) === realpathSync.native(versionFolder(VERSION));
  } catch {
    return false;
  }
}
/** An update puts the extension in place and moments later the version. */
const MOMENTS = 3_000;

export async function checkExtension(): Promise<'right' | 'other version' | 'load again'> {
  if (!isInstalled()) return 'right';
  for (const until = Date.now() + MOMENTS; ; await sleep(100)) {
    if ((await currentVersion()) !== VERSION) return 'other version';
    if (await sameExtension(RELEASE)) return 'right';
    if (Date.now() >= until) break;
  }
  await placeExtension(RELEASE);
  return (await sameExtension(RELEASE)) ? 'load again' : 'right';
}

const ASKED = 'askedToLoad';

/**
 * Does the browser still run other code than what is there now? Says so once for each code, because an extension that was
 * loaded from another folder stays what it is.
 */
export async function runsAnother(browser: Pick<Browser, 'call'>): Promise<boolean> {
  const there = isInstalled() ? await codeInPlace() : undefined;
  if (there === undefined) return false;
  const ask = (name: string, ...args: readonly Json[]) => browser.call('api', { name, args });
  if (codeFolder(JSON.stringify(await ask('runtime.getManifest'))) === there) return false;
  const asked = await ask('storage.local.get', ASKED);
  if (JSON.stringify(asked) === JSON.stringify({ [ASKED]: there })) return false;
  await ask('storage.local.set', { [ASKED]: there });
  return true;
}
