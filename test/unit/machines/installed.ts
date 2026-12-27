// Machines on which a whole release is installed, as `tabctl setup` does it, but without the internet: Node is the one that
// runs the tests, and 1Password's program is made up.
import { execFile } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { NODE, OP } from '../../../src/command/pins.ts';
import { makeRelease } from '../../../scripts/release/release.ts';
import { unpack } from '../../../src/command/download.ts';
import { newFolder } from './connector.ts';
import type { Machine } from './connector.ts';

const run = promisify(execFile);
const WINDOWS = process.platform === 'win32';
export const EXE = WINDOWS ? '.exe' : '';
const releases = newFolder('releases');

export function release(version: string, worker = 'one'): string {
  const extension = path.join(releases, `extension-${version}`);
  mkdirSync(extension, { recursive: true });
  writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify({ name: 'tabctl', version: '0' }));
  writeFileSync(path.join(extension, 'worker.js'), worker);
  return makeRelease(version, releases, extension);
}

const installed = new Map<string, Promise<string>>();

/** Installed once from each archive, and the other machines are copies of that one. */
export async function install(name: string, archive: string): Promise<Machine> {
  const first = installed.get(archive) ?? installFirst(archive);
  installed.set(archive, first);
  const from = await first;
  const home = newFolder(name);
  for (const one of readdirSync(from, { recursive: true, withFileTypes: true })) {
    const folder = path.join(home, path.relative(from, one.parentPath));
    mkdirSync(one.isDirectory() ? path.join(folder, one.name) : folder, { recursive: true });
    // tabctl replaces files and never writes into them, so machines can share them.
    if (one.isFile()) linkSync(path.join(one.parentPath, one.name), path.join(folder, one.name));
  }
  for (const launcher of readdirSync(path.join(home, 'bin'))) {
    const file = path.join(home, 'bin', launcher);
    const text = readFileSync(file, 'utf8').replaceAll(from, home);
    rmSync(file);
    writeFileSync(file, text, { mode: 0o755 });
  }
  writeFileSync(path.join(home, 'config.json'), JSON.stringify({ name, machines: {} }));
  return { home };
}

async function installFirst(archive: string): Promise<string> {
  const home = newFolder('installed');
  const tools = { node: path.join(home, 'node', NODE.version), op: path.join(home, 'op', OP.version) };
  for (const folder of Object.values(tools)) mkdirSync(folder, { recursive: true });
  try {
    linkSync(process.execPath, path.join(tools.node, `node${EXE}`));
  } catch {
    copyFileSync(process.execPath, path.join(tools.node, `node${EXE}`));
  }
  writeFileSync(path.join(tools.op, `op${EXE}`), '#!/bin/sh\necho "[]"\n');
  chmodSync(path.join(tools.op, `op${EXE}`), 0o755);

  const folder = newFolder('unpacked');
  await unpack(archive, folder);
  const main = path.join(folder, path.basename(archive, '.tar.gz'), 'src/command/main.ts');
  for (const step of ['prepare', 'take-over'])
    await run(process.execPath, [main, step], { env: { ...process.env, TABCTL_HOME: home } });
  return home;
}

export const LAUNCHER = WINDOWS ? 'tabctl.cmd' : 'tabctl';
/** A command of an installed tabctl, as a shell starts it. */
export const tabctl = (machine: Machine, ...args: readonly string[]): readonly string[] => [
  ...(WINDOWS ? ['cmd.exe', '/d', '/c'] : []),
  path.join(machine.home, 'bin', LAUNCHER),
  ...args,
];

export interface Told {
  readonly text: string;
  readonly code: number;
}

export async function ask(machine: Machine, ...args: readonly string[]): Promise<Told> {
  try {
    const [program = '', ...rest] = tabctl(machine, ...args);
    const { stdout, stderr } = await run(program, rest);
    return { text: stdout + stderr, code: 0 };
  } catch (error) {
    const { stdout, stderr, code } = error as { stdout: string; stderr: string; code: number };
    return { text: stdout + stderr, code };
  }
}
