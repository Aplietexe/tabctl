// Runs as a person of machines.ts, in the place of a browser: a script gives back the first file it was given.
import { copyFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { startStandIn } from '../unit/machines/stand-in.ts';

const home = process.env['TABCTL_HOME'] ?? '';
await startStandIn({
  home,
  version: readFileSync(path.join(home, 'current'), 'utf8').trim(),
  run({ files: [file], code }) {
    if (file === undefined) return { ok: true, parts: [{ text: `ran ${code}` }] };
    const back = path.join(path.dirname(file), 'back.bin');
    copyFileSync(file, back);
    return { ok: true, parts: [{ text: 'copied' }], files: [back] };
  },
});
console.log('ready');
