// The helper that sees which app is in front is a process of its own. An update ends its program, and it has to go with
// that one, because the next program starts its own.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { serve } from '../../../src/program/server.ts';
import { within } from '../../../src/program/within.ts';
import type { ProfileId } from '../../../src/shared/names.ts';
import { announce } from '../../../src/shared/reach.ts';

const home = mkdtempSync(path.join(tmpdir(), 'tabctl-helper-'));
process.env['TABCTL_HOME'] = home;
after(() => rmSync(home, { recursive: true, force: true }));

const profile = 'p1' as ProfileId;

/** Ends as the real ones do: with its input. Until then it has a connection to the test. */
const HELPER = `require('node:net').connect(process.argv[1]).on('error', () => {});
process.stdin.resume().on('end', () => process.exit(0));
console.error('ready');`;

/** A program with a helper that has handed its memory to a keeper, as before each update. */
function programWith(port: number): string {
  const from = (file: string) => JSON.stringify(pathToFileURL(path.resolve('src', file)).href);
  const file = path.join(home, 'program.mjs');
  const text = `import { watcher } from ${from('os/run.ts')};
import { keep } from ${from('program/update/keeper.ts')};
await watcher(process.execPath, ['-e', ${JSON.stringify(HELPER)}, '${port}']).ready;
await keep({ profile: '${profile}', key: 'old', memory: 'what it knew' });
process.stdin.once('data', () => process.exit(0));
console.log('ready');`;
  writeFileSync(file, text);
  return file;
}

for (const how of ['ends', 'is killed'] as const)
  test(`the helper ends when its program ${how}, although the keeper stays`, { timeout: 30_000 }, async (t) => {
    const helpers = createServer().listen(0, '127.0.0.1');
    t.after(() => helpers.close());
    const starts = once(helpers, 'connection') as Promise<[Socket]>;
    await once(helpers, 'listening');
    const program = spawn(process.execPath, [programWith((helpers.address() as AddressInfo).port)], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const [[helper]] = await Promise.all([starts, once(program.stdout, 'data')]);
    // Windows breaks the connection of a process that ends.
    helper.resume().on('error', () => {});
    const gone = new Promise<true>((done) => void helper.once('close', () => done(true)));

    if (how === 'ends') program.stdin.write('end\n');
    else program.kill('SIGKILL');
    assert.equal(await within(5000, gone), true, 'the helper is still there');

    const { promise: brought, resolve } = Promise.withResolvers<string | undefined>();
    const next = await serve(
      'new',
      '1.0.0',
      async (ask) => {
        if (ask.ask === 'inherit') resolve(ask.secrets);
        return { ok: true, parts: [] };
      },
      assert.fail,
    );
    t.after(() => next.close());
    const { port } = next;
    await announce({ pid: 1, began: 1, port, key: 'new', browser: 'chrome', profile, version: '1.0.0' });
    assert.equal(await brought, 'what it knew');
    rmSync(path.join(home, 'run'), { recursive: true });
  });
