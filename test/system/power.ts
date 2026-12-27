// The power goes at every step of an update, on three kinds of disk. Whatever is on the disk then, the computer starts with
// the version before or with the new one, never with half of one, and the same command brings it to the new one.
// On a machine of your own: TABCTL_THROWAWAY=1 node test/system/power.ts [ext4] [xfs] [btrfs]
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { NODE, OP } from '../../src/command/pins.ts';
import { sha256 } from '../../src/command/download.ts';
import { launchers } from '../../src/command/launchers.ts';
import { filesIn, sameFiles } from '../../src/shared/extension-files.ts';
import { otherRelease } from '../harness/releases.ts';
import { attach, detach, KINDS, newDisk, newStore } from './disks.ts';
import type { DiskKind } from './disks.ts';
import { onlyOnThrowawayMachines, sudo } from './person.ts';

onlyOnThrowawayMachines();
const run = promisify(execFile);
const me = execFileSync('id', ['-un'], { encoding: 'utf8' }).trim();
const wanted = KINDS.filter((kind) => process.argv.length < 3 || process.argv.includes(kind));
const work = mkdtempSync('/var/tmp/tabctl-power-');
const store = await newStore(path.join(work, 'disks'), me);

// The new version needs another Node too. These two can only say which version they are.
const standIn = (version: string) =>
  Buffer.concat([Buffer.from(`#!/bin/sh\necho v${version}\nexit\n`), randomBytes(3_000_000)]);
const nodes = { before: standIn(NODE.version), next: standIn('99.0.0') };
const packed = path.join(work, 'node-v99.0.0-linux-x64/bin');
mkdirSync(packed, { recursive: true });
writeFileSync(path.join(packed, 'node'), nodes.next);
execFileSync('tar', ['-cJf', path.join(work, 'node.tar.xz'), '-C', work, 'node-v99.0.0-linux-x64']);
const archived = readFileSync(path.join(work, 'node.tar.xz'));
const server = http.createServer((_, response) => response.end(archived)).listen(0, '127.0.0.1');
await new Promise((ready) => server.once('listening', ready));
const { port } = server.address() as AddressInfo;

const releases = path.join(work, 'releases');
// The first one is removed by the update, as nothing can still run from it.
const [older, before, next] = [
  otherRelease('0.9.0', releases),
  otherRelease('1.0.0', releases),
  otherRelease('1.1.0', releases, {
    otherExtension: true,
    edits: [
      { file: 'src/command/tools.ts', find: 'https://nodejs.org', put: `http://127.0.0.1:${port}` },
      { file: 'src/command/pins.ts', find: `version: '${NODE.version}'`, put: "version: '99.0.0'" },
      { file: 'src/command/pins.ts', find: NODE.sha256['linux-x64.tar.xz'], put: sha256(archived) },
    ],
  }),
];
for (const archive of [older, before, next]) execFileSync('tar', ['-xf', archive, '-C', releases]);
const unpacked = (version: string) => path.join(releases, `tabctl-${version}`);

/** What an update does on a machine without a browser, with the code of the version in use. */
async function update(home: string, env: NodeJS.ProcessEnv = {}): Promise<void> {
  const inUse = readFileSync(path.join(home, 'current'), 'utf8').trim();
  const code = pathToFileURL(path.join(home, 'versions', inUse, 'src/command/step.ts')).href;
  const steps = [
    { do: 'receive', version: '1.1.0', path: next, sha256: sha256(readFileSync(next)) },
    { do: 'switch', version: '1.1.0' },
  ];
  const script = `const { takeStep } = await import(${JSON.stringify(code)});
    for (const step of ${JSON.stringify(steps)}) {
      const { ok, why } = await takeStep(step);
      if (!ok) throw Error(why);
    }`;
  await run(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TABCTL_HOME: home, ...env },
  });
}

/** Of these two versions, which one is there? Neither, if any of it is missing or not whole. */
async function look(home: string): Promise<{ readonly version: string; readonly extension: string }> {
  const read = (file: string) => readFileSync(path.join(home, file));
  const version = read('current').toString().trim();
  assert.match(version, /^1\.[01]\.0$/, 'which version is in use');
  for (const name of readdirSync(path.join(home, 'versions')).filter((one) => !one.startsWith('.')))
    assert.ok(await sameFiles(path.join(home, 'versions', name), unpacked(name)), `version ${name} is whole`);

  const manifest = JSON.parse(read('extension/manifest.json').toString()) as { version: string };
  const from = path.join(unpacked(manifest.version), 'extension');
  for (const file of (await filesIn(from)).filter((one) => one !== 'manifest.json'))
    assert.ok(read(`extension/${file}`).equals(readFileSync(path.join(from, file))), `extension/${file} is whole`);

  // The way it is started. Any version can use the Node of the other.
  for (const [name, text] of Object.entries(launchers()))
    assert.equal(read(`bin/${name}`).length > 100, text.length > 100);
  assert.ok(read('connector/mcp.ts').equals(readFileSync(path.join(unpacked(version), 'src/connector/mcp.ts'))));
  assert.ok(
    Object.values(nodes).some((one) => one.equals(read('node/node'))),
    'node is whole',
  );
  assert.equal(read('op/op').toString(), 'op', '1Password’s program is whole');
  return { version, extension: manifest.version };
}

async function install(home: string): Promise<void> {
  mkdirSync(home, { mode: 0o700 });
  for (const [name, version, data] of [
    ['node', NODE.version, nodes.before],
    ['op', OP.version, 'op'],
  ] as const) {
    mkdirSync(path.join(home, name, version), { recursive: true });
    writeFileSync(path.join(home, name, version, name), data, { mode: 0o755 });
  }
  const env = { ...process.env, TABCTL_HOME: home };
  for (const version of ['0.9.0', '1.0.0'])
    for (const step of ['prepare', 'take-over'])
      execFileSync(process.execPath, [path.join(unpacked(version), 'src/command/main.ts'), step], { env });
  // One that is younger stays, because another update may be about to use it.
  const twoHoursAgo = new Date(Date.now() - 7200_000);
  utimesSync(path.join(home, 'versions/0.9.0'), twoHoursAgo, twoHoursAgo);
}

interface Moment {
  readonly name: string;
  readonly what: string;
}

/** Everything on the disk, but for names that are made up each time. */
async function stateOf(home: string): Promise<string> {
  const files = await filesIn(home);
  const known = files.map((file) => [
    file.replace(/\.new-\d+|\.unpacked-\w+|new-\w+|\.\w+\.new$/, 'made up'),
    sha256(readFileSync(path.join(home, file))),
  ]);
  return sha256(Buffer.from(JSON.stringify(known)));
}

interface Seen {
  /** Which two came up, and how often. */
  readonly versions: Map<string, number>;
  readonly states: Set<string>;
  readonly failures: string[];
}

/** The computer starts again with what was on this disk. */
async function startsAgain(folder: string, { name, what }: Moment, seen: Seen): Promise<void> {
  const at = path.join(folder, name);
  const home = path.join(at, '.tabctl');
  await attach(`${folder}/${name}.img`, at);
  try {
    // Most changes are not safe yet at the next moment, so the disk is as it was.
    const state = await stateOf(home);
    if (seen.states.has(state)) return;
    seen.states.add(state);
    const { version, extension } = await look(home);
    const both = `version ${version}, extension ${extension}`;
    seen.versions.set(both, (seen.versions.get(both) ?? 0) + 1);
    // A browser starts the program, and that puts its own extension back.
    const repair = pathToFileURL(path.join(home, 'versions', version, 'src/program/update/repair.ts')).href;
    const script = `console.log(await (await import(${JSON.stringify(repair)})).checkExtension())`;
    const env = { ...process.env, TABCTL_HOME: home };
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', script], { env });
    assert.equal(stdout.trim(), extension === version ? 'right' : 'load again');
    assert.deepEqual(await look(home), { version, extension: version });

    await update(home);
    assert.deepEqual(await look(home), { version: '1.1.0', extension: '1.1.0' });
    assert.ok(readFileSync(path.join(home, 'node/node')).equals(nodes.next), 'the new Node is in use');
    // With nothing left to do, one whose removal was not safe on the disk yet stays, whole, until the next update.
    if (version !== '1.1.0') assert.ok(!existsSync(path.join(home, 'versions/0.9.0')), 'the oldest version is gone');
  } catch (error) {
    const why = error instanceof Error ? error.message : 'unknown';
    seen.failures.push(`the power goes before: ${what}\n    ${why.trim().split('\n').slice(-6).join('\n    ')}`);
  } finally {
    await detach(at);
  }
}

async function check(kind: DiskKind): Promise<void> {
  const start = Date.now();
  const folder = path.join(store, kind);
  mkdirSync(folder);
  const disk = path.join(folder, 'disk.img');
  const at = path.join(folder, 'disk');
  await newDisk(disk, at, kind, 400, me);
  const home = path.join(at, '.tabctl');
  await install(home);
  assert.deepEqual(await look(home), { version: '1.0.0', extension: '1.0.0' });
  await sudo('sync', '-f', at);
  writeFileSync(path.join(folder, 'all'), '');
  await update(home, {
    TEST_DISK: disk,
    TEST_COPIES: folder,
    NODE_OPTIONS: `--import=${pathToFileURL(path.join(import.meta.dirname, 'power/watch.ts')).href}`,
  });
  await detach(at);

  const moments = readFileSync(path.join(folder, 'all'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Moment);
  assert.ok(moments.length > 40, `${moments.length} moments`);
  const seen: Seen = { versions: new Map(), states: new Set(), failures: [] };
  const left = [...moments];
  const worker = async () => {
    for (let one = left.pop(); one; one = left.pop()) await startsAgain(folder, one, seen);
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  const { versions, states, failures } = seen;
  for (const failure of failures) console.log(failure);
  if (failures.length) process.exitCode = 1;
  // With power gone at so many moments, each of the two must have come up.
  assert.ok(versions.has('version 1.0.0, extension 1.0.0') && versions.has('version 1.1.0, extension 1.1.0'));
  const counts = [...versions].map(([what, count]) => `${count} × ${what}`).join('; ');
  const seconds = ((Date.now() - start) / 1000).toFixed(0);
  console.log(
    `${failures.length ? 'FAIL' : 'ok  '} ${kind}: ${moments.length} moments, ${states.size} different disks, ` +
      `${failures.length} wrong (${counts}) in ${seconds} s`,
  );
}

try {
  // Each to its end: a disk that is still in use cannot be taken away.
  for (const done of await Promise.allSettled(wanted.map(check))) {
    if (done.status === 'fulfilled') continue;
    console.error(done.reason);
    process.exitCode = 1;
  }
} finally {
  server.close();
  await sudo('umount', '-R', store).catch(console.error);
  await sudo('rm', '-rf', work);
}
