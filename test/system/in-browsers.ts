// Runs the checks of a folder in real browsers: each file has a browser of its own, and they run side by side.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';

const KINDS = ['chrome', 'vivaldi'];

/** The command line: [chrome] [vivaldi] [part of a file's name …] */
export async function runFiles(folder: string): Promise<void> {
  const words = process.argv.slice(2);
  const kinds = words.filter((word) => KINDS.includes(word));
  const parts = words.filter((word) => !KINDS.includes(word));
  const files = readdirSync(folder)
    .filter((file) => file.endsWith('.test.ts') && (parts.length === 0 || parts.some((part) => file.includes(part))))
    .map((file) => path.join(folder, file));

  // Only Linux gives each browser a screen, a mouse and a keyboard of its own. A busy one takes a processor and a half.
  const together = process.platform === 'linux' ? Math.max(1, Math.floor(availableParallelism() / 1.5)) : 1;
  if (files.length === 0) {
    // without a file, `node --test` runs every test there is
    console.error('No check has such a name.');
    process.exitCode = 1;
    return;
  }
  let failed = false;
  for (const kind of kinds.length ? kinds : KINDS) {
    console.log(`\n${kind}`);
    // --test-force-exit: a browser that did not start leaves things open, and the run would never end
    const args = ['--test', '--test-force-exit', `--test-concurrency=${together}`, '--test-reporter=spec', ...files];
    const env = { ...process.env, TABCTL_TEST_BROWSER: kind };
    const run = spawn(process.execPath, args, { stdio: 'inherit', env });
    const code = await new Promise((done) => run.once('exit', done));
    failed ||= code !== 0;
  }
  process.exitCode = failed ? 1 : 0;
}
