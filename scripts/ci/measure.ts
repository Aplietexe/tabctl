import { spawnSync } from 'node:child_process';
import { powershell, windows } from '../../src/os/windows.ts';
for (const n of [1, 2, 3]) {
  const start = Date.now();
  console.log(
    'began',
    await windows.began(process.pid + 0),
    Math.round(performance.timeOrigin),
    await powershell('1'),
    Date.now() - start,
    'ms',
    n,
  );
}
const again = (n: string, files: string[]) => {
  const start = Date.now();
  const { stdout } = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...files], { encoding: 'utf8' });
  console.log(
    n,
    Date.now() - start,
    '\n',
    stdout
      .split('\n')
      .filter((l) => /✔|✖|actual|closed/.test(l))
      .join('\n'),
  );
};
again('alone', ['test/unit/machines/again.test.ts']);
again('alone', ['test/unit/machines/again.test.ts']);
again('together', ['test/unit/machines/*.test.ts']);
again('unit', ['test/unit/program/*.test.ts']);
process.exit(0);
