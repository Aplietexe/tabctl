// Everything that needs a real browser, one set after another, each of them in parallel inside: npm run system chrome
// What a set printed is shown only when it failed. Takes about ten minutes.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

if (process.argv.length > 3 || (process.argv[2] ?? 'chrome') !== 'chrome')
  throw Error('Usage: npm run system [chrome]');
const built = mkdtempSync(path.join(tmpdir(), 'tabctl-extension-'));

const SETS: Readonly<Record<string, readonly string[]>> = {
  // Each browser gets one of its own later. Here a mistake in it is seen at once.
  'the extension can be built': ['scripts/release/build-extension.ts', built],
  'what agents read': ['test/system/words.ts'],
  'extension and relay': ['test/system/browser-side.ts'],
  files: ['test/system/files.ts'],
  login: ['test/system/login.ts'],
  'windows and printing': ['test/system/windows.ts'],
  'end to end': ['test/end-to-end/run.ts'],
};

function run(args: readonly string[]): Promise<{ readonly ok: boolean; readonly said: string }> {
  return new Promise((done) => {
    let said = '';
    const child = spawn(process.execPath, args, { cwd: path.join(import.meta.dirname, '../..') });
    for (const from of [child.stdout, child.stderr]) from.on('data', (text) => (said += String(text)));
    child.on('close', (code) => done({ ok: code === 0, said }));
  });
}

const summary: string[] = [];
for (const [name, args] of Object.entries(SETS)) {
  const start = Date.now();
  const { ok, said } = await run(args);
  if (!ok) {
    console.log(said);
    process.exitCode = 1;
  }
  const line = `${ok ? 'ok    ' : 'FAIL  '} ${name} (${Math.round((Date.now() - start) / 1000)} s)`;
  summary.push(line);
  console.log(line);
}
rmSync(built, { recursive: true, force: true });
console.log(`\nchrome\n${summary.join('\n')}`);
