// Everything that needs no browser, side by side: npm run check
import { spawn } from 'node:child_process';

const CHECKS: Readonly<Record<string, readonly string[]>> = {
  format: ['node_modules/oxfmt/bin/oxfmt', '--check'],
  types: ['scripts/types.ts'],
  lint: ['node_modules/oxlint/bin/oxlint', '--type-aware'],
  'rules of the code': ['scripts/code-rules.ts'],
  'unit tests': ['--test', 'test/unit/!(machines)/*.test.ts'],
  'tests of machines': ['--test', 'test/unit/machines/*.test.ts'],
};

const start = Date.now();
const seconds = (): string => `${((Date.now() - start) / 1000).toFixed(1)} s`;

function run(name: string, args: readonly string[]): Promise<boolean> {
  return new Promise((done) => {
    let said = '';
    const child = spawn(process.execPath, args, { cwd: new URL('..', import.meta.url) });
    for (const from of [child.stdout, child.stderr]) from.on('data', (text) => (said += String(text)));
    child.on('close', (code) => {
      if (code !== 0) console.log(said);
      console.log(`${code === 0 ? 'ok    ' : 'FAIL  '} ${name} (${seconds()})`);
      done(code === 0);
    });
  });
}

const all = await Promise.all(Object.entries(CHECKS).map(([name, args]) => run(name, args)));
if (!all.every(Boolean)) process.exitCode = 1;
