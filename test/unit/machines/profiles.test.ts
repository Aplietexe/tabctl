// Which profile is which, and what is left behind by programs that ended badly.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import { beganNow, endLeftover } from '../../../src/os/leftover.ts';
import { allKnown, browserName, findProfile, localState, remember } from '../../../src/os/profiles.ts';
import { system } from '../../../src/os/system.ts';
import { replaceFile } from '../../../src/shared/home.ts';
import type { ProfileId } from '../../../src/shared/names.ts';
import { announce, announced, withdraw } from '../../../src/shared/reach.ts';
import type { Running } from '../../../src/shared/reach.ts';
import { assertMode, newFolder } from './connector.ts';

let home = '';
beforeEach(() => {
  home = newFolder('home');
  process.env['TABCTL_HOME'] = home;
});

const a = 'aaa' as ProfileId;
const b = 'bbb' as ProfileId;
const at = (folder: string, name: string) => ({ data: '/data', folder, name });

test('a profile that gets another name: agents learn the new one, and the old one still means it', async () => {
  await remember(a, 'chrome', at('Default', 'Person 1'));
  const now = await remember(a, 'chrome', at('Default', 'Work'));
  assert.deepEqual(now.labels, ['Person 1', 'Work']);
  // Back again, and nothing is said twice.
  assert.deepEqual((await remember(a, 'chrome', at('Default', 'Person 1'))).labels, ['Work', 'Person 1']);
});

test('two profiles never have the same name, also not one the other had before', async () => {
  await remember(a, 'chrome', at('Default', 'Me'));
  await remember(a, 'chrome', at('Default', 'Work'));
  const second = await remember(b, 'chrome', at('Profile 1', 'me'));
  assert.deepEqual(second.labels, ['me (Profile 1)']);
  // The same name in another browser is another name.
  assert.deepEqual((await remember('ccc' as ProfileId, 'vivaldi', at('Default', 'Me'))).labels, ['Me']);
  const all = await allKnown();
  assert.deepEqual(
    all.map((one) => browserName(one, all)),
    ['chrome/Work', 'chrome/me (Profile 1)', 'vivaldi'],
  );
});

test('programs that start in the same moment', async () => {
  const names = ['b', 'a'].map((id) => id as ProfileId);
  // Each round one of them is a little later, so that what the two read and write crosses in every way.
  for (let round = 0; round < 60; round += 1) {
    process.env['TABCTL_HOME'] = path.join(home, String(round));
    const start = async (id: ProfileId, turns: number) => {
      for (let i = 0; i < turns; i += 1) await new Promise((later) => setImmediate(later));
      await remember(id, 'chrome', at(`Profile ${id}`, 'Work'));
    };
    await Promise.all(names.map((id, i) => start(id, i * (round % 20))));
    const labels = (await allKnown()).map((one) => one.labels.at(-1));
    assert.equal(new Set(labels).size, names.length, labels.join());
  }
});

test('the browser says which folder has the profile, and the extension’s storage says which it is', async () => {
  const data = path.join(home, 'data');
  const storage = (folder: string) => path.join(data, folder, 'Local Extension Settings', 'ext');
  for (const folder of ['Default', 'Profile 1']) mkdirSync(storage(folder), { recursive: true });
  writeFileSync(path.join(storage('Profile 1'), '000003.log'), Buffer.from(`\0\x01id"${b}"\xff`, 'latin1'));
  const state = { profile: { last_used: 'Default', info_cache: { Default: { name: 'Me' }, 'Profile 1': {} } } };
  writeFileSync(path.join(data, 'Local State'), JSON.stringify(state));
  assert.deepEqual(await findProfile([path.join(home, 'none'), data], b, 'ext'), {
    data,
    folder: 'Profile 1',
    name: '',
  });
  assert.equal(await findProfile([data], a, 'ext'), undefined);
  assert.equal((await localState(data))?.lastUsed, 'Default');
  // A profile without a name of its own yet is called what its folder is called.
  assert.deepEqual((await remember(b, 'chrome', { data, folder: 'Profile 1', name: '' })).labels, ['Profile 1']);
  for (const damaged of ['', '{"profile":', '{"profile":{"info_cache":[]}}', '[]']) {
    writeFileSync(path.join(data, 'Local State'), damaged);
    assert.equal(await localState(data), undefined);
  }
});

test('a file is replaced as a whole, only the person can read it, and nothing is left beside it', async () => {
  const file = path.join(home, 'folder/config.json');
  const texts = Array.from({ length: 20 }, (_, i) => String(i).repeat(50_000));
  await replaceFile(file, 'first');
  const writing = Promise.all(texts.map((text) => replaceFile(file, text)));
  let done = false;
  void writing.then(() => (done = true));
  while (!done) {
    const text = readFileSync(file, 'utf8');
    assert.ok(text === 'first' || texts.includes(text), `${text.length} characters`);
    await new Promise((later) => setImmediate(later));
  }
  assert.deepEqual(readdirSync(path.dirname(file)), ['config.json']);
  assertMode(file, 0o600);
  assertMode(path.dirname(file), 0o700);
});

const program = (pid: number, began: number): Running => ({
  pid,
  began,
  port: 1,
  key: 'key',
  browser: 'chrome',
  profile: a,
  version: '1',
});

test('a program that hangs is ended by the next one, and no other program is', async (t) => {
  // One that does not listen to a polite request.
  const leftover = new URL('../../../src/os/leftover.ts', import.meta.url);
  const code = `process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);
    console.log((await import('${leftover}')).beganNow())`;
  const hangs = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => hangs.kill('SIGKILL'));
  const began = await new Promise<number>((said) => hangs.stdout.once('data', (data) => said(Number(data))));
  const { pid } = hangs;
  assert.ok(pid);

  // The number of its process is right, but that process began at another time: it is another program.
  await announce(program(pid, began - 60_000));
  assert.equal(await endLeftover(a, system), false);
  assert.equal(hangs.exitCode ?? hangs.signalCode, null);

  await announce(program(pid, began));
  const ended = new Promise((gone) => hangs.once('exit', gone));
  assert.equal(await endLeftover(a, system), true);
  await ended;
  assert.equal(await endLeftover(a, system), false);
});

test('a program takes back its own address, never that of the one that followed', async () => {
  await announce(program(1, beganNow()));
  await withdraw(a, 'another key');
  assert.equal((await announced(a))?.key, 'key');
  await withdraw(a, 'key');
  assert.equal(await announced(a), undefined);
});
