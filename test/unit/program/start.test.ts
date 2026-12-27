// The program as the browser starts it, when the browser then does not do what the program needs.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Frames, frame } from '../../../src/program/framing.ts';

const MAIN = path.resolve(import.meta.dirname, '../../../src/program/main.ts');
const HELLO = { profile: 'p', vivaldi: false, userAgent: 'u', extension: 'e', version: '0', front: true };

test('one that cannot begin its work says why and ends, and only then the browser starts another', async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'tabctl-start-'));
  const child = spawn(process.execPath, [MAIN], {
    env: { ...process.env, TABCTL_HOME: home },
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  t.after(() => {
    child.kill('SIGKILL');
    rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  });
  const frames = new Frames();
  child.stdout.on('data', (piece: Buffer) => {
    for (const { id, op } of frames.push(piece).map((text) => JSON.parse(text)))
      child.stdin.write(
        frame(JSON.stringify(op === 'hello' ? { reply: id, result: HELLO } : { reply: id, error: 'not now' })),
      );
  });
  await once(child, 'exit', { signal: AbortSignal.timeout(20_000) });
  const [log = ''] = readdirSync(path.join(home, 'log'));
  assert.match(readFileSync(path.join(home, 'log', log), 'utf8'), /it did not get to work.*not now/s);
});
