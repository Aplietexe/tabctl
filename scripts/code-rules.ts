// The core gets the time and everything else it knows from outside, or its tests would prove nothing about it. Here are
// lines that would tie it to a clock, chance, Node or a browser. The compiler or oxlint must refuse each, with the
// settings that the core itself has. Exits with an error if one gets through.
//
// And one that nothing else refuses: a line for agents that is not made in src/shared/answer.ts.
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FORBIDDEN = [
  // A clock.
  '() => Date.now()',
  '() => new Date()',
  '() => globalThis.Date.now()',
  '() => performance.now()',
  '() => Temporal.Now.instant()',
  '() => new Intl.DateTimeFormat().format()',
  '() => setTimeout(() => 0, 1)',
  '() => globalThis.setTimeout(() => 0, 1)',
  // Chance. Giving `Math` another name first gets through, but nobody does that by accident.
  '() => Math.random()',
  "() => Math['random']()",
  '() => { const { random } = Math; return random(); }',
  '() => crypto.randomUUID()',
  // Something that is only there later.
  'async () => 1',
  'async () => { await 1; }',
  '() => Promise.resolve(1)',
  '() => globalThis.Promise.resolve(1)',
  '() => Array.fromAsync([1])',
  // Node, a browser, or a file outside.
  '() => process.pid',
  "() => require('node:fs')",
  "() => import('node:fs')",
  "() => import('../outside.ts')",
  '() => import.meta.url',
  "() => fetch('http://x')",
  '() => chrome.tabs',
  '() => document.title',
  '() => console.log(1)',
  // Code that nobody can check.
  "() => eval('Date.now()')",
  "() => new Function('return Date.now()')()",
];
/** Whole files. */
const FORBIDDEN_IMPORTS = [
  "import { readFileSync } from 'node:fs';\nexport const added = readFileSync;",
  "import * as fc from 'fast-check';\nexport const added = fc;",
  "import { outside } from '../outside.ts';\nexport const added = outside;",
  "export * from '../outside.ts';",
];
const ALLOWED = [
  'export const added = () => Math.max(1, 2);',
  "import { neighbour } from './neighbour.ts';\nexport const added = neighbour;",
];

const at = (path: string) => fileURLToPath(new URL(`../${path}`, import.meta.url));

function run(folder: string, script: string, ...args: string[]): Promise<string> {
  return new Promise((done) => {
    let said = '';
    const child = spawn(process.execPath, [at(script), ...args], { cwd: folder });
    for (const from of [child.stdout, child.stderr]) from.on('data', (text) => (said += String(text)));
    child.on('close', () => done(said));
  });
}

/** What got through although it must not, or the reverse. */
export async function mistakes(): Promise<string[]> {
  const lines = [...FORBIDDEN.map((line) => `export const added = ${line};`), ...FORBIDDEN_IMPORTS];
  const all = [...lines, ...ALLOWED];
  const folder = mkdtempSync(join(tmpdir(), 'tabctl-rules-'));
  const core = join(folder, 'src/core');
  try {
    mkdirSync(core, { recursive: true });
    for (const settings of ['package.json', '.oxlintrc.json', 'tsconfig.base.json', 'src/core/tsconfig.json'])
      cpSync(at(settings), join(folder, settings));
    symlinkSync(at('node_modules'), join(folder, 'node_modules'), 'junction');
    writeFileSync(join(core, 'neighbour.ts'), 'export const neighbour = 1;\n');
    writeFileSync(join(folder, 'src/outside.ts'), 'export const outside = 1;\n');
    for (const [i, text] of all.entries()) writeFileSync(join(core, `line${i}.ts`), `${text}\n`);
    const said = await Promise.all([
      run(folder, 'node_modules/typescript/bin/tsc', '-p', 'src/core', '--pretty', 'false'),
      run(folder, 'node_modules/oxlint/bin/oxlint', '--type-aware', '--format', 'unix', 'src/core'),
    ]);
    const isRefused = (i: number) => said.some((text) => text.includes(`line${i}.ts`));
    return all.flatMap((text, i) =>
      isRefused(i) === i < lines.length ? [] : [`${isRefused(i) ? 'refused' : 'got through'}: ${text}`],
    );
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/** A line that agents take for tabctl's own, made by hand. Text of a page could get into it. Parsers name the field too. */
const BY_HAND = /(?<!object\()\{\s*line:/;
const MAKES_LINES = join('shared', 'answer.ts');

function linesByHand(): string[] {
  const src = at('src');
  return readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && file !== MAKES_LINES)
    .filter((file) => BY_HAND.test(readFileSync(join(src, file), 'utf8')))
    .map((file) => `makes a line by hand, which only src/shared/answer.ts may: src/${file}`);
}

if (import.meta.main) {
  const wrong = [...(await mistakes()), ...linesByHand()];
  for (const one of wrong) console.error(one);
  process.exitCode = wrong.length ? 1 : 0;
}
