// Runs one set in one browser and writes down what came of it. Started by run.ts, one process for each set.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inspect } from 'node:util';
import type { Said } from './agent.ts';
import { always } from './always.ts';
import { Bench, type Wish } from './bench.ts';
import type { Check, Test } from './checks.ts';
import { note, watchTheComputer, writeRecord } from '../../harness/record.ts';
import { IS_SLOW, PATIENCE_MS } from '../../harness/patience.ts';
import { SETS } from '../sets.ts';
import { happens, reason, sleep, word } from './wait.ts';

export interface Outcome {
  readonly name: string;
  readonly ok: boolean;
  readonly ms: number;
  readonly wrong: readonly string[];
  /** An action took longer than a script gives it, in a browser that is slow on purpose. That is no fault, but may hide one. */
  readonly late?: boolean;
}

export interface Order extends Wish {
  readonly set: string;
  /** Only the checks with this in their name. */
  readonly only?: string;
}

const inFull = (answers: readonly Said[]): string =>
  answers.map((a) => `>>> ${a.asked.code ?? JSON.stringify(a.asked)}\n${a.text}\n`).join('\n');

function test(bench: Bench, wrong: string[], answers: Said[]): Test {
  const k = word(6);
  const address =
    (base: string) =>
    (at: string, more: Record<string, string | number> = {}) => {
      const u = new URL(at, base);
      for (const [name, value] of Object.entries({ ...more, k })) u.searchParams.set(name, String(value));
      return u.href;
    };
  const show = (seen: unknown) =>
    seen === undefined ? '' : `\n${(typeof seen === 'string' ? seen : inspect(seen, { depth: 6 })).slice(0, 2500)}`;
  const t: Test = {
    bench,
    site: bench.site,
    get witness() {
      return bench.witness;
    },
    vault: bench.vault,
    kind: bench.kind,
    k,
    page: address(bench.site.url),
    otherSite: address(bench.site.other),
    run: (code, more) => t.ask({ code, ...more }),
    ask: async (ask) => {
      const said = await bench.mainAgent.ask(ask);
      answers.push(said);
      return said;
    },
    end: async (said, from) => {
      while (said.running) said = await (from ?? t).ask({ job: said.job ?? '' });
      return said;
    },
    agent: () => bench.agent(),
    is: (right, what, seen) => {
      if (!right) wrong.push(what + show(seen));
    },
    has: (text, pattern, what) => t.is(pattern.test(text), `${what} (looked for ${String(pattern)})`, text),
    hasNot: (text, pattern, what) => t.is(!pattern.test(text), `${what} (found ${String(pattern)})`, text),
    told: (what) => bench.site.told.filter((x) => x.k === k && x.what === what),
    heard: async (what, times = 1) => {
      await happens(() => t.told(what).length >= times, PATIENCE_MS);
      return t.told(what).length === times;
    },
    hits: (at) => bench.site.hits.filter((h) => h.k === k && h.path === at),
  };
  return t;
}

async function carryOut(bench: Bench, c: Check, folder: string): Promise<Outcome> {
  const wrong: string[] = [];
  const answers: Said[] = [];
  const start = Date.now();
  let late: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, no) => {
    late = setTimeout(() => no(new Error(`not done after ${c.within} ms`)), c.within);
  });
  await Promise.race([c.run(test(bench, wrong, answers)), limit]).catch((e: unknown) =>
    wrong.push(e instanceof Error ? (e.stack ?? e.message).split('\n').slice(0, 5).join('\n') : String(e)),
  );
  clearTimeout(late);
  const file = path.join(folder, c.name.replaceAll(/[^\w-]+/g, ' ').slice(0, 80));
  if (wrong.length > 0) {
    note('test', `has failed: ${wrong.join('\n')}`);
    console.log(
      writeRecord(
        `${bench.kind} ${path.basename(path.dirname(folder))}`,
        c.name,
        start,
        bench.gate.log(),
        bench.product.errors().join('\n'),
      ),
    );
    await bench.display?.picture(`${file}.png`);
  }
  writeFileSync(`${file}.txt`, `${wrong.join('\n\n')}\n\n${inFull(answers)}`);
  const tookLonger = IS_SLOW && answers.some(({ text }) => /Timeout \d+ms exceeded/.test(text));
  return { name: c.name, ok: wrong.length === 0, ms: Date.now() - start, wrong, late: tookLonger };
}

async function main(order: Order): Promise<void> {
  const say = (o: Outcome) => process.send?.(o) ?? console.log(o);
  const set = SETS.find((s) => s.name === order.set);
  if (!set) throw new Error(`there is no set ${order.set}`);
  const answers = path.join(order.folder, 'answers');
  mkdirSync(answers, { recursive: true });
  const start = Date.now();
  watchTheComputer();
  let bench: Bench;
  try {
    bench = await Bench.start(order, set);
  } catch (e) {
    console.log(writeRecord(`${order.kind} ${order.set}`, 'start', start, []));
    return void say({ name: 'the browser starts with tabctl', ok: false, ms: Date.now() - start, wrong: [reason(e)] });
  }
  const mine = (c: Check) => (!c.only || c.only === order.kind) && (!order.only || c.name.includes(order.only));
  const checks = set.checks.filter(mine);
  const line = checks.filter((c) => !c.alone);
  const lane = async () => {
    for (let c = line.shift(); c; c = line.shift()) say(await carryOut(bench, c, answers));
  };
  await Promise.all(Array.from({ length: set.options.atOnce ?? 4 }, lane));
  for (const c of checks.filter((x) => x.alone)) say(await carryOut(bench, c, answers));
  const before = Date.now();
  // What the program writes a moment later counts too.
  await sleep(2500);
  const findings = await always(bench).catch((e: unknown) => [{ name: 'always', wrong: [reason(e)] }]);
  // Also what agents of their own were told.
  writeFileSync(path.join(answers, 'all agents.txt'), inFull(bench.answers));
  for (const f of findings) say({ name: f.name, ok: f.wrong.length === 0, ms: Date.now() - before, wrong: f.wrong });
  await bench.stop();
}

// What a check began and did not wait for ends with the browser. Everything else that nobody waits for is a mistake here.
process.on('unhandledRejection', (e) => {
  if (!/Connection closed|not connected/i.test(reason(e))) throw e;
});
// run.ts sends the order as the only argument.
await main(JSON.parse(process.argv[2] ?? '{}') as Order);
process.exit(0);
