// Releases that differ from the one of this folder: in their number, in the extension, or in a line of code that a test
// changes on purpose.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeRelease } from '../../scripts/release/release.ts';

export interface Edit {
  readonly file: string;
  /** Is in the file once. */
  readonly find: string;
  readonly put: string;
}
export interface Difference {
  /** Browsers have to load it again. */
  readonly otherExtension?: boolean;
  readonly edits?: readonly Edit[];
}

/** Gives back the path of the archive. Its hash is beside it. */
export function otherRelease(version: string, to: string, { otherExtension, edits }: Difference = {}): string {
  const extension = otherExtension ? changedExtension(version, to) : undefined;
  const archive = makeRelease(version, to, extension);
  return edits?.length ? edited(archive, edits) : archive;
}

/** As scripts/release/build-extension.ts does it: other code is in another folder. */
function changedExtension(version: string, to: string): string {
  const extension = path.join(to, `extension-${version}`);
  execFileSync(process.execPath, [
    path.resolve(import.meta.dirname, '../../scripts/release/build-extension.ts'),
    extension,
  ]);
  const manifest = path.join(extension, 'manifest.json');
  const words = readFileSync(manifest, 'utf8');
  const code = /"([^"/]+)\/worker\.js"/.exec(words)?.[1] ?? '';
  appendFileSync(path.join(extension, code, 'worker.js'), `\n// version ${version}\n`);
  const other = `code-${version.replaceAll('.', '-')}`;
  renameSync(path.join(extension, code), path.join(extension, other));
  writeFileSync(manifest, words.replace(code, other));
  return extension;
}

function edited(archive: string, edits: readonly Edit[]): string {
  const folder = mkdtempSync(`${archive}-`);
  const name = path.basename(archive, '.tar.gz');
  execFileSync('tar', ['-xf', archive, '-C', folder]);
  for (const { file, find, put } of edits) {
    const place = path.join(folder, name, file);
    const parts = readFileSync(place, 'utf8').split(find);
    if (parts.length !== 2) throw Error(`${file} has ${parts.length - 1} times: ${find}`);
    writeFileSync(place, parts.join(put));
  }
  execFileSync('tar', ['-czf', archive, '-C', folder, name]);
  rmSync(folder, { recursive: true, force: true });
  const hash = createHash('sha256').update(readFileSync(archive)).digest('hex');
  writeFileSync(`${archive}.sha256`, `${hash}  ${name}.tar.gz\n`);
  return archive;
}
