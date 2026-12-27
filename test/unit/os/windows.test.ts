// What we ask Windows, with a program of the test in the place of its PowerShell.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { windows } from '../../../src/os/windows.ts';

// A real Windows starts no script under that name.
test(
  'scripts that wait for the same browser start one PowerShell',
  { skip: process.platform === 'win32' },
  async (t) => {
    const root = mkdtempSync(path.join(tmpdir(), 'tabctl-windows-'));
    const before = process.env['SystemRoot'];
    process.env['SystemRoot'] = root;
    t.after(() => {
      if (before === undefined) delete process.env['SystemRoot'];
      else process.env['SystemRoot'] = before;
      rmSync(root, { recursive: true });
    });
    const folder = path.join(root, 'System32/WindowsPowerShell/v1.0');
    mkdirSync(folder, { recursive: true });
    const started = path.join(root, 'started');
    writeFileSync(path.join(folder, 'powershell.exe'), `#!/bin/sh\necho x >> '${started}'\necho 1700\n`, {
      mode: 0o755,
    });
    const count = () => readFileSync(started, 'utf8').split('\n').length - 1;

    assert.deepEqual(new Set(await Promise.all(Array.from({ length: 40 }, () => windows.began(7)))), new Set([1700]));
    assert.equal(count(), 1);
    // Another process can have that number later.
    const asked = windows.began(8);
    // Only now, because the program that was just started has a time limit of its own.
    t.mock.timers.enable({ apis: ['setTimeout'] });
    await asked;
    t.mock.timers.tick(5_000);
    t.mock.timers.reset();
    await windows.began(8);
    assert.equal(count(), 3);
  },
);
