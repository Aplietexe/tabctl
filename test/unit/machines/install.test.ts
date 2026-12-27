// What `tabctl setup` takes from the internet, and what it leaves to the person.
import assert from 'node:assert/strict';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { once } from 'node:events';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { downloadPinned, sha256 } from '../../../src/command/download.ts';
import { whyNotStarted } from '../../../src/command/launchers.ts';
import { forPerson } from '../../../src/command/person.ts';
import { assertMode } from './connector.ts';
import { ask, install, release } from './installed.ts';

test('a file from the internet that is not the one it should be is refused', async (t) => {
  let sent = 'the program';
  const server = http.createServer((_, response) => response.end(sent)).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/node.zip`;
  const hash = sha256(Buffer.from(sent));
  assert.equal((await downloadPinned(url, hash)).toString(), 'the program');
  sent = 'another program';
  await assert.rejects(downloadPinned(url, hash), /is not the file it should be/);
});

test('what is broken in the folder of tabctl is repaired, and what is not is said', { timeout: 60_000 }, async (t) => {
  const machine = await install('mac', release('1.0.0'));
  process.env['TABCTL_HOME'] = machine.home;
  t.after(() => delete process.env['TABCTL_HOME']);
  assert.equal(await whyNotStarted(), undefined);

  const inHome = (file: string) => path.join(machine.home, file);
  if (process.platform !== 'win32') {
    // One that can be read and not be started, and two that cannot be read.
    const broken = [
      ['bin/program', 0o644, 0o755],
      ['connector/mcp.ts', 0, 0o600],
      ['extension/worker.js', 0, 0o644],
    ] as const;
    for (const [file, mode] of broken) {
      // Machines of these tests share their files.
      const text = readFileSync(inHome(file));
      rmSync(inHome(file));
      writeFileSync(inHome(file), text, { mode });
    }
    assert.match((await whyNotStarted()) ?? '', /EACCES/);
    assert.equal((await ask(machine, 'take-over')).code, 0);
    for (const [file, , mode] of broken) assertMode(inHome(file), mode);
    assert.equal(await whyNotStarted(), undefined);
    // Whoever cannot do more with a file than others is not in the way.
    chmodSync(inHome('bin/program'), 0o700);
    assert.equal((await ask(machine, 'take-over')).code, 0);
    assertMode(inHome('bin/program'), 0o700);
  }

  const main = inHome('versions/1.0.0/src/program/main.ts');
  rmSync(main);
  assert.match((await whyNotStarted()) ?? '', /Cannot find module .*main\.ts/);
  writeFileSync(main, 'const = 1;\n');
  assert.match((await whyNotStarted()) ?? '', /SyntaxError/);
  writeFileSync(main, '');
  assert.equal(await whyNotStarted(), 'it ended at once with code 0');
});

test('the person is asked for what is still missing, and for nothing else', () => {
  const left = { extension: '/x/extension', hasLogins: true, command: 'tabctl' };
  assert.equal(forPerson({ ...left, kind: 'linux', missing: new Map() }), 'The person has nothing to do.');

  const both = new Map([
    ['chrome', ['Me']],
    ['vivaldi', ['Me', 'Work']],
  ] as const);
  const [chrome = '', vivaldi = ''] = forPerson({ ...left, kind: 'macos', missing: both }).split('\n2. ');
  assert.match(chrome, /1\. In Chrome:\n.*chrome:\/\/extensions/);
  assert.match(vivaldi, /^In Vivaldi, in each profile that agents should use \(Me, Work\):\n.*vivaldi:\/\/extensions/);
  // Without this, Vivaldi asks the person where to put each file, and tells nobody else.
  assert.match(vivaldi, /"Save Files to Default Location Without Asking" has to be on/);
  assert.doesNotMatch(chrome, /Save Files/);
});
