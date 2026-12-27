// A machine that was off for months still has to be understood, and has to understand what comes from newer ones. Only a
// script needs the same version on both sides.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { parseAnswer, parseAsk, parseFromMachine, parseToMachine } from '../../../src/shared/wire-in.ts';
import type * as Now from '../../../src/shared/wire.ts';
import { ask, install, release, tabctl } from './installed.ts';
import { startStandIn } from './stand-in.ts';
import type * as First from './wire-first.ts';

type AnswersOfFirst = 'answer' | 'step' | 'browsers' | 'file' | 'failed';
type With<M, K extends string> = K extends string ? Extract<M, { readonly [key in K]: unknown }> : never;
/** The compiler refuses these when a field was removed, renamed, made necessary or changed. */
export const understood = {
  ask: (old: First.Ask): Now.Ask => old,
  toMachine: (old: First.ToMachine): Now.ToMachine => old,
  answer: (now: Now.Answer): First.Answer => now,
  fromMachine: (now: With<Now.FromMachine, AnswersOfFirst>): First.FromMachine => now,
};

const RUN: First.AskRun = {
  ask: 'run',
  version: '1.0.0',
  job: '57ab',
  call: 'c',
  code: 'x',
  tab: '812',
  files: ['/a'],
  at: 'mac/chrome',
  waitMs: 1,
};
/** One of each. The compiler asks for the missing ones. */
const ASKS: { readonly [K in First.Ask['ask']]: Extract<First.Ask, { ask: K }> } = {
  run: RUN,
  collect: { ask: 'collect', job: '57ab', had: 3, waitMs: 1, at: 'mac' },
  list: { ask: 'list', at: 'mac' },
  stop: { ask: 'stop', job: '57ab', at: 'mac' },
  interrupt: { ask: 'interrupt', call: 'c' },
  version: { ask: 'version' },
  hold: { ask: 'hold', forMs: 30_000 },
  sure: { ask: 'sure' },
  release: { ask: 'release' },
  switch: { ask: 'switch', reloadExtension: true },
  inherit: { ask: 'inherit', secrets: 's' },
};
const STEPS: { readonly [K in First.UpdateStep['do']]: Extract<First.UpdateStep, { do: K }> } = {
  receive: { do: 'receive', version: '1.1.0', path: '/a', sha256: 'x' },
  hold: { do: 'hold', forMs: 1 },
  sure: { do: 'sure' },
  release: { do: 'release' },
  switch: { do: 'switch', version: '1.1.0' },
};
const FILES: { readonly [K in First.FileStep['do']]: Extract<First.FileStep, { do: K }> } = {
  begin: { do: 'begin', name: 'a/0/b' },
  chunk: { do: 'chunk', path: '/a', at: 0, base64: 'eA==' },
  end: { do: 'end', path: '/a', size: 1, sha256: 'x' },
  stat: { do: 'stat', path: '/a' },
  read: { do: 'read', path: '/a', at: 0, length: 1 },
};
const ANSWER: Required<First.Answer> = {
  ok: true,
  parts: [{ line: 'a' }, { text: 'b' }],
  files: ['/a'],
  images: [{ mime: 'image/png', base64: 'eA==' }],
  running: { job: '57ab', had: 1 },
  again: 'updating',
  unknownJob: true,
  version: '1.0.0',
  secrets: 's',
};
const TO: readonly First.ToMachine[] = [
  ...Object.values(ASKS).map(
    (one) => ({ n: 1, place: { machine: 'mac', browser: 'chrome', profile: 'Work' }, ask: one }) as const,
  ),
  ...Object.values(STEPS).map((step) => ({ n: 1, step })),
  ...Object.values(FILES).map((file) => ({ n: 1, file })),
  { n: 1, browsers: true },
];
const FROM: readonly First.FromMachine[] = [
  { n: 1, answer: ANSWER, browser: 'chrome/Work' },
  { n: 1, step: { ok: false, why: 'x' } },
  { n: 1, browsers: ['chrome'] },
  { n: 1, file: { path: '/a', base64: 'eA==', size: 1, sha256: 'x' } },
  { n: 1, failed: 'x' },
];

/** What a later version may add, in every object of a message. */
function later(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(later);
  if (typeof value !== 'object' || value === null) return value;
  return { ...Object.fromEntries(Object.entries(value).map(([key, one]) => [key, later(one)])), addedLater: { a: 1 } };
}

test('every message of the first version is read, also with fields that a later version added', () => {
  for (const [parse, messages] of [
    [parseAsk, Object.values(ASKS)],
    [parseAnswer, [ANSWER, { ok: false, parts: [] }]],
    [parseToMachine, TO],
    [parseFromMachine, FROM],
  ] as const)
    for (const message of messages) {
      assert.deepEqual(parse(message), message);
      assert.deepEqual(parse(later(message)), message);
    }
});

test('every field that an answer can have now arrives', () => {
  const now: Required<Now.Answer> = { ...ANSWER, leftMs: 5, neverRan: true, onlyInMemory: true, front: 1 };
  assert.deepEqual(parseAnswer(now), now);
});

test('two machines with other versions: jobs can be listed, collected and stopped both ways, and no script runs', async (t) => {
  const [mac, pc] = await Promise.all([install('mac', release('1.0.0')), install('pc', release('1.1.0'))]);
  const know = (machine: typeof mac, name: string, other: string, there: typeof mac) =>
    writeFileSync(
      path.join(machine.home, 'config.json'),
      JSON.stringify({ name, machines: { [other]: tabctl(there, 'serve') } }),
    );
  know(mac, 'mac', 'pc', pc);
  know(pc, 'pc', 'mac', mac);
  const programs = [await startStandIn({ ...mac, version: '1.0.0' }), await startStandIn({ ...pc, version: '1.1.0' })];
  t.after(() => Promise.all(programs.map((program) => program.close())));

  await Promise.all(
    (
      [
        [mac, 'pc', programs[1]],
        [pc, 'mac', programs[0]],
      ] as const
    ).map(async ([from, to, program]) => {
      const job = await ask(to === 'pc' ? pc : mac, 'run', 'x').then(() => program?.ran()[0]);
      const name = `${to}/job-${job}`;
      assert.match((await ask(from, 'list')).text, new RegExp(name.replace('/job', '/chrome/job')));
      assert.match((await ask(from, 'collect', name)).text, /^ran x$/m);
      assert.match((await ask(from, 'stop', name)).text, new RegExp(`stopped ${job}`));
      assert.equal(program?.ran().length, 1);
    }),
  );
});
