// The command that tabctl gives to agents and people, typed into the shells that they have.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { typed } from '../../../src/shared/home.ts';

const windows = process.platform === 'win32';
const folder = mkdtempSync(path.join(tmpdir(), 'tabctl-typed-'));
after(() => rmSync(folder, { recursive: true, force: true }));

/** A program in a folder of this name, which says what it was given. */
function programIn(name: string): string {
  mkdirSync(path.join(folder, name), { recursive: true });
  const file = path.join(folder, name, windows ? 'tool.cmd' : 'tool');
  writeFileSync(file, windows ? '@echo got %1\r\n' : '#!/bin/sh\necho "got $1"\n');
  chmodSync(file, 0o755);
  return file;
}
const says =
  (shell: string, ...before: readonly string[]) =>
  (command: string) =>
    execFileSync(shell, [...before, command], { encoding: 'utf8' }).trim();

test('a path that needs no quotes has none, and slashes that every shell of Windows takes', () => {
  assert.equal(typed('/home/me/.tabctl/bin/tabctl', 'linux'), '/home/me/.tabctl/bin/tabctl');
  assert.equal(typed('C:\\Users\\José\\.tabctl\\bin\\tabctl.cmd', 'win32'), 'C:/Users/José/.tabctl/bin/tabctl.cmd');
  assert.equal(typed("C:\\Users\\Ann O'Neil\\tabctl.cmd", 'win32'), "& 'C:\\Users\\Ann O''Neil\\tabctl.cmd'");
});

test('whatever the folder of the person is called, the shell runs it', () => {
  const shell = windows ? says('powershell.exe', '-NoProfile', '-Command') : says('/bin/sh', '-c');
  for (const name of ['plain', 'two words', "Ann O'Neil", 'a $HOME `b` & (c)'])
    assert.equal(shell(`${typed(programIn(name))} update`), 'got update', name);
});

const BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
test('and the bash of Git too, where it needs no quotes', { skip: !existsSync(BASH) }, (t) => {
  const command = typed(programIn('plain'));
  // GitHub's machines have a short name with a ~ on the way there.
  if (command.startsWith('&')) return t.skip('the folder for temporary files has a name that needs quotes');
  assert.equal(says(BASH, '-c')(`${command} update`), 'got update');
});
