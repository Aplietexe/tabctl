// A process of its own that keeps the memory of a program between its end and the start of the next one. The browser starts
// that one only once the first has ended, and whoever ordered the update may be gone by then. Nothing of it gets on disk.
import { spawn } from 'node:child_process';
import { text as all } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ProfileId } from '../../shared/names.ts';
import { announced, profileId, talk } from '../../shared/reach.ts';
import { object, text } from '../../shared/wire-in.ts';

interface Kept {
  readonly profile: ProfileId;
  readonly key: string;
  readonly memory: string;
}
const kept = object<Kept>({ profile: profileId, key: text, memory: text });

/** Resolves once another process has it all. Then this one can end. */
export function keep(what: Kept): Promise<void> {
  const keeper = spawn(process.execPath, [import.meta.filename], {
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  return new Promise((done, failed) => {
    keeper.once('error', failed);
    keeper.once('exit', () => failed(new Error('the keeper ended')));
    keeper.stdin.once('error', failed);
    keeper.stdout.once('data', () => {
      keeper.unref();
      done();
    });
    keeper.stdin.end(JSON.stringify(what));
  });
}

/** A browser that has not started the next program by then was closed. */
const LONGEST = 60_000;

async function main(): Promise<void> {
  const { profile, key, memory } = kept(JSON.parse(await all(process.stdin)));
  process.stdout.write('kept\n');
  // Also when a program takes it and never answers.
  setTimeout(() => process.exit(), LONGEST);
  for (; ; await sleep(50)) {
    const next = await announced(profile);
    if (!next || next.key === key) continue;
    const answer = await talk(next, { ask: 'inherit', secrets: memory }).catch(() => undefined);
    if (answer?.ok) return;
  }
}

if (import.meta.main) {
  await main();
  process.exit(0);
}
