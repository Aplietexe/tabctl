// Loaded into each process of an update by power.ts. Before every change to the disk it takes a copy of the whole disk, as
// it is at that moment: names that are there already, and of the contents only what is safe.
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { COPY } from '../disks.ts';

const { TEST_DISK: disk = '', TEST_COPIES: copies = '', TABCTL_HOME: home = '' } = process.env;

function copy(what: string): void {
  const name = String(process.hrtime.bigint());
  const [program, ...args] = COPY;
  execFileSync(program, [...args, disk, path.join(copies, `${name}.img`)]);
  appendFileSync(path.join(copies, 'all'), `${JSON.stringify({ name, what })}\n`);
}

const say = (name: string, args: readonly unknown[]): string =>
  `${name} ${args
    .filter((one) => typeof one === 'string')
    .map((one) => path.relative(home, one))
    .join(' → ')}`;

type Work = (...args: unknown[]) => unknown;
const all = fs as unknown as Record<string, Work>;
for (const name of ['rename', 'link', 'rm', 'mkdir', 'mkdtemp', 'writeFile', 'copyFile', 'cp', 'chmod', 'open']) {
  const real = all[name];
  if (!real) throw Error(`there is no ${name}`);
  all[name] = (...args) => {
    const [first, how] = args;
    const writes = name !== 'open' || (typeof how === 'string' && how !== 'r');
    if (writes && typeof first === 'string' && first.startsWith(home)) copy(say(name, args));
    return real(...args);
  };
}
syncBuiltinESMExports();
process.on('exit', () =>
  copy(
    `the end of ${process.argv
      .slice(1)
      .map((one) => path.basename(one))
      .join(' ')}`,
  ),
);
