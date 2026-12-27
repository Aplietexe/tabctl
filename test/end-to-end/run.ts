// Uses the whole product as an agent does, in a real browser.
//   node test/end-to-end/run.ts [chrome|vivaldi] [words in the names of sets, with | between] [options]
//   --from <folder>         another copy of tabctl, such as one that was broken on purpose
//   --name <words>          only the checks with these words in their name (also --only)
//   --times 5               each set so many times
//   --slow 1                with late messages, as on a busy computer. Each time adds one to the number that decides which
//   --at-once 4             how many sets run at the same time
//   --part 1/4              only these of them, when other computers do the rest
//   --out <folder>          where everything is written
//   --headless
import { fork, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { checksFor } from './support/checks.ts';
import type { Order, Outcome } from './support/one.ts';
import { SETS } from './sets.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string' },
    name: { type: 'string' },
    only: { type: 'string' },
    'at-once': { type: 'string' },
    times: { type: 'string', default: '1' },
    slow: { type: 'string' },
    part: { type: 'string', default: '1/1' },
    out: { type: 'string', default: path.join(os.homedir(), '.tabctl-test', 'end-to-end') },
    headless: { type: 'boolean', default: false },
  },
});
const kind = positionals[0] === 'vivaldi' ? 'vivaldi' : 'chrome';
const filter = positionals.find((p) => p !== 'chrome' && p !== 'vivaldi');
// A browser with its pages takes about 1.5 GB, and a processor and a half while it is busy. Vivaldi takes far more: with two
// on four processors, one click in some hundred is not answered in 10 seconds.
const processors = kind === 'vivaldi' ? Math.floor(os.cpus().length / 4) : Math.ceil(os.cpus().length * 0.6);
const carries = Math.max(1, Math.min(Math.floor(os.totalmem() / 1.8e9), processors));
const atOnce = Number(values['at-once'] ?? carries);

const named = SETS.filter((s) => {
  if (s.options.only && s.options.only !== kind) return false;
  return filter
    ? new RegExp(`^(${filter})$`).test(s.name) || (!s.options.asked && new RegExp(filter).test(s.name))
    : !s.options.asked;
});
if (named.length === 0) throw Error(`no set is called ${filter}`);
const [part = 1, parts = 1] = values.part.split('/').map(Number);
const only = values.name || values.only;
const wanted = named.filter((set, i) => i % parts === part - 1 && checksFor(set, kind, only).length > 0);

/** Nothing takes so long but what hangs. */
const SET_MS = 900_000;

type State = 'ok' | 'late' | 'FAIL';
interface Result {
  readonly set: string;
  readonly state: State;
  readonly outcome: Outcome;
}
const counts: Record<State, number> = { ok: 0, late: 0, FAIL: 0 };
const all: Result[] = [];
const start = Date.now();

function run(set: string, round: number): Promise<void> {
  const folder = path.join(values.out, kind, round === 1 ? set : `${set} ${round}`);
  if (existsSync(folder)) rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  mkdirSync(folder, { recursive: true });
  const order: Order = {
    set,
    kind,
    folder,
    headless: values.headless,
    ...(values.from && { from: path.resolve(values.from) }),
    ...(only && { only }),
  };
  const began = Date.now();
  return new Promise((done) => {
    const p = fork(path.join(import.meta.dirname, 'support/one.ts'), [JSON.stringify(order)], {
      stdio: 'inherit',
      detached: true,
      ...(values.slow && { env: { ...process.env, TABCTL_TEST_SLOW: String(Number(values.slow) + round - 1) } }),
    });
    let any = false;
    const note = (outcome: Outcome) => {
      any = true;
      const s = outcome.ok ? 'ok' : outcome.late ? 'late' : 'FAIL';
      counts[s]++;
      all.push({ set, state: s, outcome });
      console.log(`${s.padEnd(6)} ${set}: ${outcome.name} (${(outcome.ms / 1000).toFixed(1)} s)`);
      if (s !== 'ok')
        for (const w of outcome.wrong.slice(0, 6)) console.log(`         ${w.replaceAll('\n', '\n         ')}`);
    };
    // Only one.ts writes to this channel.
    p.on('message', (m) => note(m as Outcome));
    const late = setTimeout(() => {
      note({
        name: 'the set ends',
        ok: false,
        ms: Date.now() - began,
        wrong: [`still going after ${SET_MS / 60_000} minutes`],
      });
      stopAll(p.pid, folder);
    }, SET_MS);
    p.on('close', (code, signal) => {
      clearTimeout(late);
      if (!any || code !== 0)
        note({ name: 'the set runs', ok: false, ms: Date.now() - began, wrong: [`it ended with ${signal ?? code}`] });
      console.log(`       ${set}: ${Math.round((Date.now() - began) / 1000)} s in all`);
      stopAll(p.pid, folder);
      done();
    });
  });
}

/** The set's process and everything it started and did not end itself. */
function stopAll(pid: number | undefined, folder: string): void {
  if (!pid || process.platform === 'win32') return;
  // A browser that the product opened belongs to nobody. It would go on beside the sets that come after.
  spawnSync('pkill', ['-KILL', '-f', `${folder}/`]);
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Nothing is left, as it should be.
  }
}

/** What other computers on the same machine took of the processor, and all there was. Then checks of time can fail. */
function processor(): readonly number[] {
  if (process.platform !== 'linux') return [0, 0];
  const spent = readFileSync('/proc/stat', 'utf8').split('\n', 1).join().trim().split(/\s+/).slice(1, 9).map(Number);
  return [spent[7] ?? 0, spent.reduce((sum, one) => sum + one, 0)];
}
const atStart = processor();

console.log(`${kind}, ${wanted.length} sets, ${atOnce} at once, ${process.platform}, Node ${process.version}`);
const results = path.join(values.out, `${kind}.json`);
mkdirSync(values.out, { recursive: true });
rmSync(results, { force: true });
const rounds = Array.from({ length: Number(values.times) }, (_, i) => i + 1).flatMap((round) =>
  wanted.map((set) => ({ set, round })),
);
const line = rounds.filter(({ set }) => !set.options.quiet);
await Promise.all(
  Array.from({ length: atOnce }, async () => {
    for (let next = line.shift(); next; next = line.shift()) await run(next.set.name, next.round);
  }),
);
for (const { set, round } of rounds.filter((next) => next.set.options.quiet)) await run(set.name, round);
writeFileSync(results, JSON.stringify(all, null, 1));
const [stolen = 0, whole = 1] = processor().map((now, i) => now - (atStart[i] ?? 0));
const share = Math.round((stolen / whole) * 100);
const summary = Object.entries(counts).filter(([, n]) => n);
console.log(
  `${summary.map(([s, n]) => `${n} ${s}`).join(', ')}, ${Math.round((Date.now() - start) / 1000)} s. Everything is in ${values.out}`,
);
if (share >= 5)
  console.log(`Others took ${share} % of this computer's processor meanwhile. Checks of time can fail then.`);
// Those come after every set, whatever it was about.
const none = !all.some(({ outcome }) => !outcome.name.startsWith('always:'));
if (none) console.log(`No check has these words in its name: ${only}`);
process.exitCode = none || counts.FAIL || counts.late ? 1 : 0;
