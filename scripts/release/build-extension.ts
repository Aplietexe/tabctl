// dist/extension/: what browsers load. Only takes the types out and fills in the manifest; browsers cannot read TypeScript.
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { EXTENSION_KEY } from '../../src/shared/extension-id.ts';

const from = fileURLToPath(new URL('../../extension/', import.meta.url));
const to = process.argv[2] ?? fileURLToPath(new URL('../../dist/extension/', import.meta.url));

rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
const names = readdirSync(from).filter((name) => name !== 'tsconfig.json');
const code = new Map(
  names
    .filter((name) => name.endsWith('.ts'))
    .map((name) => {
      const text = stripTypeScriptTypes(readFileSync(from + name, 'utf8'));
      return [name.replace(/\.ts$/, '.js'), text.replace(/(from '\.\/[\w-]+)\.ts'/g, "$1.js'")];
    }),
);
// Its files are replaced under a browser that runs. So all code is in a folder that is named after what is in it, and the
// manifest, which is one file, says which one counts.
const folder = `code-${createHash('sha256')
  .update(JSON.stringify([...code]))
  .digest('hex')
  .slice(0, 12)}`;
mkdirSync(`${to}/${folder}`);
for (const [name, text] of code) writeFileSync(`${to}/${folder}/${name}`, text);
for (const name of names.filter((one) => !one.endsWith('.ts') && one !== 'manifest.json'))
  cpSync(from + name, `${to}/${name}`);

const { version } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const manifest = JSON.parse(readFileSync(`${from}manifest.json`, 'utf8'));
writeFileSync(
  `${to}/manifest.json`,
  JSON.stringify(
    {
      ...manifest,
      // browsers refuse a version of only zeros
      version: version === '0.0.0' ? '0.0.0.1' : version,
      key: EXTENSION_KEY,
      background: { ...manifest.background, service_worker: `${folder}/${manifest.background.service_worker}` },
    },
    null,
    2,
  ),
);
