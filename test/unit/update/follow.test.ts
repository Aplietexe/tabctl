// What a program finds out by itself after an update in which nobody told it anything, because it was not there to be told.
// It runs from an installed release, as only that one looks.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { install, release } from '../machines/installed.ts';
import { newFolder } from '../machines/connector.ts';
import type { Machine } from '../machines/connector.ts';

const OLD = release('1.0.0');
/** A program that never does it is a failure, and no reason to wait for ever. */
const SOON = { timeout: 20_000 };

/** Runs `code` with a file of that release. Gives what it prints, line by line. */
function inRelease(t: TestContext, machine: Machine, file: string, code: string): AsyncIterator<string> {
  const from = pathToFileURL(path.join(machine.home, 'versions/1.0.0/src/program/update', file)).href;
  const child = spawn(process.execPath, ['--input-type=module', '-e', `const it = await import('${from}');\n${code}`], {
    env: { ...process.env, TABCTL_HOME: machine.home },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  t.after(() => child.kill());
  return createInterface(child.stdout)[Symbol.asyncIterator]();
}
const replace = (file: string, text: string): void => {
  rmSync(file, { force: true });
  writeFileSync(file, text);
};

test('another version came into use without an order: the program follows once no script runs', SOON, async (t) => {
  const machine = await install('mac', OLD);
  const lines = inRelease(
    t,
    machine,
    'follow.ts',
    `let busy = 2;
     setInterval(() => {}, 1000);
     console.log('starts');
     await it.follow(async (one) => {
       const { update, ...rest } = one;
       console.log(JSON.stringify(rest));
       return { ok: one.ask !== 'hold' || busy-- <= 0, parts: [] };
     }, 200);`,
  );
  const next = async () => {
    const line = await lines.next();
    return String(line.value);
  };
  assert.equal(await next(), 'starts');
  replace(path.join(machine.home, 'current'), '1.1.0\n');
  const hold = '{"ask":"hold","forMs":0}';
  const release = '{"ask":"release"}';
  const asked = [await next(), await next(), await next(), await next(), await next(), await next()];
  const order = '{"ask":"switch","to":"1.1.0","reloadExtension":false}';
  assert.deepEqual(asked, [hold, release, hold, release, hold, order]);
});

test('the browser runs an older extension than the one that is there: it is loaded again, once', SOON, async (t) => {
  const machine = await install('mac', OLD);
  const manifest = (code: string) => JSON.stringify({ name: 'tabctl', background: { service_worker: code } });
  replace(path.join(machine.home, 'extension/manifest.json'), manifest('code-new/worker.js'));
  const lines = inRelease(
    t,
    machine,
    'repair.ts',
    `const stored = {};
     const browser = (runs) => ({
       call: async (_, { name, args: [what] }) => {
         if (name === 'runtime.getManifest') return JSON.parse(runs);
         if (name === 'storage.local.set') Object.assign(stored, what);
         return { ...stored };
       },
     });
     const said = [];
     for (const runs of ${JSON.stringify(['code-new/worker.js', 'code-old/worker.js', 'code-old/worker.js', 'worker.js'].map(manifest))})
       said.push(await it.runsAnother(browser(runs)));
     for (const one in stored) delete stored[one];
     said.push(await it.runsAnother(browser(${JSON.stringify(manifest('worker.js'))})));
     console.log(said.join());`,
  );
  // The third time it was loaded from another folder, and stays what it is.
  assert.equal((await lines.next()).value, 'false,true,false,false,true');
});

test('the folder of tabctl is a link to another disk: the same', SOON, async (t) => {
  const machine = await install('mac', OLD);
  const link = path.join(newFolder('link'), '.tabctl');
  symlinkSync(machine.home, link, 'junction');
  const lines = inRelease(
    t,
    { home: link },
    'follow.ts',
    `setInterval(() => {}, 1000);
     console.log('starts');
     await it.follow(async (one) => (console.log(one.ask), { ok: true, parts: [] }), 50);`,
  );
  assert.equal((await lines.next()).value, 'starts');
  replace(path.join(machine.home, 'current'), '1.1.0\n');
  assert.deepEqual([(await lines.next()).value, (await lines.next()).value], ['hold', 'switch']);
});
