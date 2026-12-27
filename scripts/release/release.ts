// One archive with everything a version of tabctl needs, and its hash: node scripts/release/release.ts 1.2.3
// It gives the same bytes for the same files, whoever makes it. Made for others only on Linux: Windows does not know which
// files are programs.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { tar } from './tar.ts';

const REPOSITORY = path.resolve(import.meta.dirname, '../..');
const FIRST_START = 'scripts/release/first-start';

/** `extension`: one that is built already. Gives back the path of the archive. */
export function makeRelease(version: string, to: string, extension?: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`"${version}" is not a version like 1.2.3`);
  const folder = mkdtempSync(path.join(tmpdir(), 'tabctl-release-'));
  const name = `tabctl-${version}`;
  const release = path.join(folder, name);
  const from = (file: string) => path.join(REPOSITORY, file);
  try {
    cpSync(from('src'), path.join(release, 'src'), {
      recursive: true,
      filter: (file) => !file.endsWith('tsconfig.json'),
    });
    const { packages } = JSON.parse(readFileSync(from('package-lock.json'), 'utf8')) as {
      packages: Record<string, { dev?: boolean }>;
    };
    for (const [at, { dev }] of Object.entries(packages))
      if (at !== '' && !dev) cpSync(from(at), path.join(release, at), { recursive: true });
    for (const file of readdirSync(from(FIRST_START)))
      cpSync(from(path.join(FIRST_START, file)), path.join(release, file));
    cpSync(from('LICENSE'), path.join(release, 'LICENSE'));

    const { type, dependencies } = JSON.parse(readFileSync(from('package.json'), 'utf8'));
    writeFileSync(
      path.join(release, 'package.json'),
      `${JSON.stringify({ name: 'tabctl', version, type, dependencies }, null, 2)}\n`,
    );
    if (extension) cpSync(extension, path.join(release, 'extension'), { recursive: true });
    else
      execFileSync(process.execPath, [from('scripts/release/build-extension.ts'), path.join(release, 'extension')], {
        stdio: 'inherit',
      });
    const manifest = path.join(release, 'extension/manifest.json');
    writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, 'utf8')), version }, null, 2));
    chmodSync(path.join(release, 'tabctl'), 0o755);

    mkdirSync(to, { recursive: true });
    const archive = path.join(to, `${name}.tar.gz`);
    const packed = gzipSync(tar(folder, name), { level: 9 });
    writeFileSync(archive, packed);
    const hash = createHash('sha256').update(packed).digest('hex');
    writeFileSync(`${archive}.sha256`, `${hash}  ${name}.tar.gz\n`);
    return archive;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const options = {
    to: { type: 'string', default: path.join(REPOSITORY, 'dist') },
    extension: { type: 'string' },
  } as const;
  const { values, positionals } = parseArgs({ allowPositionals: true, options });
  console.log(makeRelease(positionals[0]?.replace(/^v/, '') ?? '', values.to, values.extension));
}
