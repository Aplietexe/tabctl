// The compiler, once for each part, because each part may see different things: the core neither Node nor a browser.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const tsc = fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url));
const run = (project: string) =>
  new Promise<boolean>((done) =>
    spawn(process.execPath, [tsc, '-p', project], { stdio: 'inherit' }).on('close', (code) => done(code === 0)),
  );
const good = await Promise.all(['.', 'src/core', 'extension'].map(run));
process.exitCode = good.every(Boolean) ? 0 : 1;
