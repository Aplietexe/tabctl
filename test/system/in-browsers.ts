// Runs the checks of a folder in real browsers: each file has a browser of its own, and they run side by side.
import { readdirSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { run } from 'node:test';
import { inspect, parseArgs } from 'node:util';

const KINDS = ['chrome', 'vivaldi'];
const USAGE = `[chrome] [vivaldi] [part of a file's name …]
  --name <pattern>   only the checks whose names fit it
  --times <number>   each file so many times
  --slow <number>    with late messages, as on a busy computer. The number decides which, and each time adds one to it
  --at-once <number> so many browsers`;
/** Whatever is not done by then hangs. */
const FILE_MS = 25 * 60_000;

interface Round {
  readonly kind: string;
  readonly file: string;
  readonly number: number;
}
interface Outcome {
  readonly count: number;
  readonly skipped: number;
  readonly failed: readonly { readonly name: string; readonly why: unknown }[];
}

function asked(folder: string) {
  const text = { type: 'string' } as const;
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { name: text, times: text, slow: text, 'at-once': text },
  });
  const number = (key: 'times' | 'slow' | 'at-once', otherwise: number): number => {
    const given = Number(values[key] || otherwise);
    if (!Number.isInteger(given) || given < 0) throw Error(`--${key} takes a number.\n${USAGE}`);
    return given;
  };
  const parts = positionals.filter((word) => !KINDS.includes(word));
  const kinds = positionals.filter((word) => KINDS.includes(word));
  const all = readdirSync(folder).filter((file) => file.endsWith('.test.ts'));
  const unknown = parts.filter((part) => !all.some((file) => file.includes(part)));
  if (unknown.length) throw Error(`No file has such a name: ${unknown.join(', ')}. There is: ${all.join(', ')}`);
  const files = all.filter((file) => parts.length === 0 || parts.some((part) => file.includes(part)));
  // Only Linux gives each browser a screen, a mouse and a keyboard of its own. A busy one takes a processor and a half.
  const together = process.platform === 'linux' ? Math.max(1, Math.floor(availableParallelism() / 1.5)) : 1;
  return {
    rounds: (kinds.length ? kinds : KINDS).flatMap((kind) =>
      Array.from({ length: number('times', 1) }, (_, i) => i + 1).flatMap((n) =>
        files.map((file): Round => ({ kind, file: path.join(folder, file), number: n })),
      ),
    ),
    name: values.name || undefined,
    slow: values.slow ? number('slow', 0) : undefined,
    together: number('at-once', together),
  };
}

async function runOne(
  { kind, file, number }: Round,
  name?: string,
  slow?: number,
): Promise<Outcome & { said: string }> {
  const failed: { name: string; why: unknown }[] = [];
  let count = 0;
  let skipped = 0;
  let said = '';
  const stream = run({
    files: [file],
    // a browser that did not start leaves things open, and the run would never end
    execArgv: ['--test-force-exit'],
    env: {
      ...process.env,
      TABCTL_TEST_BROWSER: kind,
      TABCTL_TEST_ROUND: String(number),
      ...(slow !== undefined && { TABCTL_TEST_SLOW: String(slow + number - 1) }),
    },
    signal: AbortSignal.timeout(FILE_MS),
    ...(name && { testNamePatterns: [new RegExp(name)] }),
  });
  for await (const { type, data } of stream) {
    if (type === 'test:stdout' || type === 'test:stderr') said += data.message;
    // Of the file: without it, of all files, and then a file without a check counts as one.
    if (type === 'test:summary' && data.file) {
      count += data.counts.tests;
      skipped += data.counts.skipped + data.counts.todo;
    }
    if (type === 'test:fail') {
      const { error } = data.details;
      if ('failureType' in error && error.failureType === 'subtestsFailed') continue;
      failed.push({ name: data.name, why: 'exitCode' in error ? error : (error.cause ?? error) });
    }
  }
  if (count === 0 && failed.length === 0 && !name) failed.push({ name: path.basename(file), why: 'No check ran.' });
  return { count: count - skipped, skipped, failed, said };
}

export async function runFiles(folder: string): Promise<void> {
  const { rounds, name, slow, together } = asked(folder);
  const failures = new Map<string, { times: number; why: string }>();
  const left = rounds.toReversed();
  let count = 0;
  const work = async (): Promise<void> => {
    for (let round = left.pop(); round; round = left.pop()) {
      const began = Date.now();
      const { count: own, skipped, failed, said } = await runOne(round, name, slow);
      if (own === 0 && skipped === 0 && failed.length === 0) continue;
      count += own;
      const { kind, file, number } = round;
      const seed = slow === undefined ? '' : ` --slow ${slow + number - 1}`;
      const of = failed.length ? `${failed.length} failed` : `${own}`;
      const state = failed.length ? 'FAIL' : own ? 'ok  ' : 'skip';
      const omitted = skipped ? `, ${skipped} skipped` : '';
      const took = `${Math.round((Date.now() - began) / 1000)} s`;
      // Only what failed is worth reading.
      if (failed.length) console.log(said);
      for (const one of failed) {
        const why = inspect(one.why);
        console.log(`  ${one.name}\n    ${why.replaceAll('\n', '\n    ')}`);
        const known = failures.get(`${kind}: ${one.name}`);
        failures.set(`${kind}: ${one.name}`, { times: (known?.times ?? 0) + 1, why: why.split('\n')[0] ?? '' });
      }
      console.log(`${state} ${kind} ${path.basename(file)}${seed}: ${of}${omitted}, ${took}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(together, rounds.length) }, work));
  if (count === 0 && name) console.error(`No check ran with this name: ${name}`);
  console.log(`\n${count} checks, ${[...failures.values()].reduce((sum, { times }) => sum + times, 0)} failed`);
  for (const [what, { times, why }] of failures)
    console.log(`  ${times} times  ${what}\n           ${why.slice(0, 300)}`);
  process.exit(count === 0 || failures.size ? 1 : 0);
}
