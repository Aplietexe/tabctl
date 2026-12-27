// `tabctl update` over two machines, each with a whole release installed.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import type { TestContext } from 'node:test';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { tar } from '../../../scripts/release/tar.ts';
import { sha256 } from '../../../src/command/download.ts';
import { Link } from '../../../src/connector/link.ts';
import type { Ask } from '../../../src/shared/wire.ts';
import { assertMode, noWay } from './connector.ts';
import type { Machine } from './connector.ts';
import { ask, EXE, install, LAUNCHER, release, tabctl } from './installed.ts';
import { startStandIn } from './stand-in.ts';
import type { Options, StandIn } from './stand-in.ts';

const OLD = release('1.0.0');
const NEW = release('1.1.0');
const run = promisify(execFile);
const cutter = path.join(import.meta.dirname, 'cutter.ts');

const current = ({ home }: Machine) => readFileSync(path.join(home, 'current'), 'utf8');

/** `mac` knows `pc`. Each has a browser. */
async function pair(t: TestContext, onPc: Partial<Options> = {}, orders?: object) {
  const [mac, pc] = await Promise.all([install('mac', OLD), install('pc', OLD)]);
  const serve = tabctl(pc, 'serve');
  const file = path.join(pc.home, 'orders.json');
  if (orders) writeFileSync(file, JSON.stringify(orders));
  const machines = { pc: orders ? [process.execPath, cutter, file, ...serve] : serve };
  writeFileSync(path.join(mac.home, 'config.json'), JSON.stringify({ name: 'mac', machines }));
  const here = await startStandIn({ ...mac, version: '1.0.0' });
  const there = await startStandIn({ ...pc, version: '1.0.0', ...onPc });
  t.after(() => Promise.all([here.close(), there.close()]));
  return { mac, pc, here, there };
}
const reloads = (program: { asked: readonly Ask[] }) =>
  program.asked.flatMap((one) => (one.ask === 'switch' ? [one.reloadExtension] : []));
/** What an update asked of it. Which browser was used last is asked for besides. */
const steps = (program: { asked: readonly { ask: string }[] }) =>
  program.asked.map((one) => one.ask).filter((ask) => ask !== 'front');

// Each starts several programs, and too many at once are slower than their own time limits on a small Windows.
describe('an update', { concurrency: Math.max(2, availableParallelism()) }, () => {
  test('all machines switch, each after all have said that they wait', async (t) => {
    const { mac, pc, here, there } = await pair(t);
    const order: string[] = [];
    here.onAsk((one) => order.push(`mac ${one.ask}`));
    there.onAsk((one) => order.push(`pc ${one.ask}`));
    const { text, code } = await ask(mac, 'update', '--from', NEW);
    assert.equal(text, 'mac has version "1.1.0" now.\npc has version "1.1.0" now.\n');
    assert.equal(code, 0);
    assert.deepEqual([current(mac), current(pc)], ['1.1.0\n', '1.1.0\n']);

    const last = (what: string) => order.findLastIndex((one) => one.endsWith(what));
    const first = (what: string) => order.findIndex((one) => one.endsWith(what));
    assert.ok(last('hold') < first('sure'), order.join());
    assert.ok(first('switch') > 0);
    assert.ok(here.next() && there.next());
    // The extension is only loaded again when it is another one.
    assert.deepEqual(reloads(here), [false]);
    // Two updates at once do not mix, because each order says which one it belongs to.
    const orders = [...here.asked, ...there.asked].map((one) => ('update' in one ? one.update : undefined));
    assert.equal(new Set(orders).size, 1);
    assert.ok(orders[0]);
    // The new one works, and a second time there is nothing to do.
    assert.match((await ask(mac, 'run', '--on', 'pc', 'x')).text, /\nran x\n$/);
    const again = await ask(mac, 'update', '--from', NEW);
    assert.equal(again.code, 0);
    assert.equal(steps(there.next() ?? { asked: [] }).join(), 'run');
    // Calls that began in the old version can end in it.
    assert.deepEqual(readdirSync(path.join(pc.home, 'versions')).toSorted(), ['1.0.0', '1.1.0']);
  });

  test('a script still runs on one machine: nothing changes on any, and its name is given', async (t) => {
    const { mac, pc, here, there } = await pair(t, { busy: ['job-57ab'] });
    const { text, code } = await ask(mac, 'update', '--from', NEW);
    assert.equal(code, 1);
    assert.match(text, /^Nothing was updated on any machine.*: pc\/chrome\/job-57ab\n$/);
    assert.deepEqual([current(mac), current(pc)], ['1.0.0\n', '1.0.0\n']);
    assert.equal(steps(here).at(-1), 'release');
    assert.equal(steps(there).at(-1), 'release');
    assert.ok(![...steps(here), ...steps(there)].includes('switch'));
  });

  test('a machine that is off stays behind, and gets there with the next update', async (t) => {
    const { mac, pc } = await pair(t);
    const config = path.join(mac.home, 'config.json');
    const on = readFileSync(config);
    writeFileSync(config, JSON.stringify({ name: 'mac', machines: { pc: noWay('') } }));
    const { text, code } = await ask(mac, 'update', '--from', NEW);
    assert.equal(code, 1);
    assert.match(text, /^mac has version "1\.1\.0" now\.\npc could not be reached.*\n$/);
    assert.deepEqual([current(mac), current(pc)], ['1.1.0\n', '1.0.0\n']);

    writeFileSync(config, on);
    const again = await ask(mac, 'update', '--from', NEW);
    assert.equal(again.code, 0, again.text);
    assert.equal(current(pc), '1.1.0\n');
  });

  test('the connection breaks after the order to switch: that is said, and not guessed', async (t) => {
    const orders = { cut: 'before the answer', match: '"do":"switch"', times: 1 };
    const { mac } = await pair(t, {}, orders);
    const { text, code } = await ask(mac, 'update', '--from', NEW);
    assert.equal(code, 1);
    assert.match(text, /pc got the order to switch and then the connection broke.*not known/);
    assert.equal(current(mac), '1.1.0\n');
  });

  test(
    'the connection breaks in the middle of the switch: that machine finishes it',
    { timeout: 60_000 },
    async (t) => {
      const arrived = path.join(import.meta.dirname, 'cutter.ts'); // is there, so it is cut at once
      const orders = { cut: 'after it was sent', match: '"do":"switch"', times: 1, arrived };
      const { mac, pc, there } = await pair(t, {}, orders);
      assert.match((await ask(mac, 'update', '--from', NEW)).text, /pc got the order to switch.*not known/);
      while (!there.next()) await nextTurn(undefined, { signal: t.signal });
      assert.equal(current(pc), '1.1.0\n');
    },
  );

  test('a browser that refuses at the last moment: nothing changes there, and the next update takes it along', async (t) => {
    const refuses = new Set(['switch'] as const);
    const { mac, pc, there } = await pair(t, { refuses });
    const first = await ask(mac, 'update', '--from', NEW);
    assert.match(first.text, /pc was not updated: "chrome did not switch: it is not ready to switch"/);
    assert.equal(current(pc), '1.0.0\n');
    assert.equal(steps(there).at(-1), 'release');
    refuses.clear();
    const { text } = await ask(mac, 'update', '--from', NEW);
    assert.equal(text, 'pc has version "1.1.0" now.\nmac has version "1.1.0" now.\n');
    assert.ok(there.next());
  });

  test('a browser that still runs the version before the last update is taken along by the next one', async (t) => {
    const machine = await install('mac', NEW);
    const behind = await startStandIn({ ...machine, profile: 'p1', version: '1.0.0' });
    const ahead = await startStandIn({ ...machine, profile: 'p2', version: '1.1.0' });
    t.after(() => Promise.all([behind.close(), ahead.close()]));
    const { text } = await ask(machine, 'update', '--from', NEW);
    assert.equal(text, 'mac has version "1.1.0" now.\n');
    // The extension may be of the version before, so it is loaded again too. The other browser goes on as it was.
    assert.deepEqual(reloads(behind), [true]);
    assert.ok(behind.next());
    assert.deepEqual(steps(ahead), ['hold', 'sure', 'release']);
  });

  test('a browser starts its program in the middle of the switch: the update is over when that one has followed too', async (t) => {
    const { mac, here } = await pair(t);
    const second = { ...mac, profile: 'p2' };
    const all: StandIn[] = [];
    let isNew = false;
    let started: Promise<unknown> | undefined;
    let following: Promise<void> | undefined;
    const starts = async (version: string) => all.push(await startStandIn({ ...second, version }));
    const follow = async () => {
      await started;
      while (current(mac) !== '1.1.0\n') await nextTurn(undefined, { signal: t.signal });
      // It dies once the updater waits for it, and another one of the old version comes back first.
      await sleep(700);
      await starts('1.0.0');
      await sleep(1000);
      isNew = true;
      await starts('1.1.0');
    };
    here.onAsk((one) => {
      if (one.ask !== 'switch') return undefined;
      started ??= starts('1.0.0');
      following ??= follow();
      return started;
    });
    t.after(async () => {
      await following;
      await Promise.all(all.map((one) => one.close()));
    });
    const { text } = await ask(mac, 'update', '--from', NEW);
    assert.match(text, /^mac has version "1\.1\.0" now\.$/m);
    assert.ok(isNew);
  });

  test('files that take too long to put in place: the old version stays, because its scripts go on by then', async (t) => {
    const { mac, pc, there } = await pair(t, { leftMs: 0 });
    const { text } = await ask(mac, 'update', '--from', NEW);
    assert.match(text, /pc was not updated: "it took too long to put the new files in place"/);
    assert.equal(current(pc), '1.0.0\n');
    assert.equal(steps(there).at(-1), 'release');
  });

  test('another extension is loaded again, and a damaged archive changes nothing', async (t) => {
    const { mac, here } = await pair(t);
    const archive = release('1.2.0', 'two');
    const damaged = path.join(mac.home, path.basename(archive));
    copyFileSync(archive, damaged);
    copyFileSync(`${archive}.sha256`, `${damaged}.sha256`);
    appendFileSync(damaged, 'x');
    const { text, code } = await ask(mac, 'update', '--from', damaged);
    assert.equal(code, 1);
    assert.match(text, /is damaged/);
    assert.equal(current(mac), '1.0.0\n');

    assert.equal((await ask(mac, 'update', '--from', archive)).code, 0);
    assert.deepEqual(reloads(here), [true]);
    assert.equal(readFileSync(path.join(mac.home, 'extension/worker.js'), 'utf8'), 'two');
  });
});

test('what a release has in it, and what is installed of it', async () => {
  const { home } = await install('mac', OLD);
  for (const file of [
    `bin/${LAUNCHER}`,
    `bin/${LAUNCHER.replace('tabctl', 'program')}`,
    `node/node${EXE}`,
    `op/op${EXE}`,
  ])
    assertMode(path.join(home, file), 0o755);
  assertMode(home, 0o700);
  const inside = path.join(home, 'versions/1.0.0');
  for (const file of [
    'LICENSE',
    'node_modules/playwright-core/LICENSE',
    'node_modules/tldts/LICENSE',
    'node_modules/tldts-core/LICENSE',
    'extension/manifest.json',
  ])
    assert.ok(existsSync(path.join(inside, file)), file);
  for (const file of ['test', 'scripts']) assert.ok(!existsSync(path.join(inside, file)), file);
  assert.deepEqual(await ask({ home }, 'nonsense'), {
    text: 'tabctl: there is no "nonsense". For help: tabctl --help\n',
    code: 1,
  });
});

test('an archive that arrived changed is not installed, and a switch that fails leaves the old version in use', async () => {
  const machine = await install('mac', OLD);
  const link = new Link('mac', tabctl(machine, 'serve'));
  try {
    const step = { do: 'receive', version: '1.1.0', path: NEW } as const;
    const wrong = await link.step({ ...step, sha256: 'another' });
    assert.deepEqual([wrong.ok, wrong.version], [false, '1.0.0']);
    assert.deepEqual(readdirSync(path.join(machine.home, 'versions')), ['1.0.0']);

    const sha256 = readFileSync(`${NEW}.sha256`, 'utf8').split(' ')[0] ?? '';
    assert.deepEqual(await link.step({ ...step, sha256 }), { ok: true, why: '', version: '1.0.0' });
    // Something that cannot be replaced.
    rmSync(path.join(machine.home, 'bin', LAUNCHER));
    mkdirSync(path.join(machine.home, 'bin', LAUNCHER, 'x'), { recursive: true });
    const failed = await link.step({ do: 'switch', version: '1.1.0' });
    assert.equal(failed.ok, false);
    assert.equal(current(machine), '1.0.0\n');
  } finally {
    link.close();
  }
});

test('an archive with another version in it than its name says: refused, and nothing that is here changes', async () => {
  const machine = await install('mac', OLD);
  const link = new Link('mac', tabctl(machine, 'serve'));
  const before = readdirSync(machine.home, { recursive: true }).map(String).toSorted();
  try {
    for (const version of ['1.0.0', '..']) {
      const folder = await mkdtemp(path.join(tmpdir(), 'tabctl-other-'));
      await run('tar', ['-xf', OLD, '-C', folder]);
      renameSync(path.join(folder, 'tabctl-1.0.0'), path.join(folder, 'tabctl-2.0.0'));
      const about = path.join(folder, 'tabctl-2.0.0/package.json');
      writeFileSync(about, JSON.stringify({ ...JSON.parse(readFileSync(about, 'utf8')), version }));
      const bytes = gzipSync(tar(folder, 'tabctl-2.0.0'));
      const archive = path.join(folder, 'tabctl-2.0.0.tar.gz');
      writeFileSync(archive, bytes);
      const step = { do: 'receive', version: '2.0.0', path: archive, sha256: sha256(bytes) } as const;
      assert.equal((await link.step(step)).why, 'the archive is not version 2.0.0');
      rmSync(folder, { recursive: true });
    }
  } finally {
    link.close();
  }
  assert.deepEqual(readdirSync(machine.home, { recursive: true }).map(String).toSorted(), before);
});

test('what an update has just brought stays when this version is set up again, and what is old goes', async () => {
  const machine = await install('mac', OLD);
  const versions = path.join(machine.home, 'versions');
  const link = new Link('mac', tabctl(machine, 'serve'));
  const step = { do: 'receive', version: '1.1.0', path: NEW, sha256: sha256(readFileSync(NEW)) } as const;
  const long = new Date(Date.now() - 2 * 3600_000);
  const setUp = async () => {
    mkdirSync(path.join(versions, '0.9.0'));
    utimesSync(path.join(versions, '0.9.0'), long, long);
    const env = { ...process.env, TABCTL_HOME: machine.home };
    await run(process.execPath, [path.join(versions, '1.0.0/src/command/main.ts'), 'take-over'], { env });
    assert.deepEqual(readdirSync(versions).toSorted(), ['1.0.0', '1.1.0']);
  };
  try {
    assert.equal((await link.step(step)).ok, true);
    await setUp();
    // It had been there for long, from an update that was given up.
    utimesSync(path.join(versions, '1.1.0'), long, long);
    assert.equal((await link.step(step)).ok, true);
    await setUp();
  } finally {
    link.close();
  }
});

test('two browsers on one machine: both wait or none, and none switches while a script may start', async (t) => {
  const machine = await install('mac', OLD);
  const old = { ...machine, version: '1.0.0' };
  const one = await startStandIn({ ...old, profile: 'p1', refuses: new Set(['sure', 'switch'] as const) });
  const two = await startStandIn({ ...old, profile: 'p2', busy: ['job-57ab'] });
  const link = new Link('mac', tabctl(machine, 'serve'));
  t.after(async () => {
    link.close();
    await Promise.all([one.close(), two.close()]);
  });
  const held = await link.step({ do: 'hold', forMs: 1000 });
  assert.deepEqual(held.running, ['chrome/Default/job-57ab']);
  assert.deepEqual(
    [steps(one), steps(two)],
    [
      ['hold', 'release'],
      ['hold', 'release'],
    ],
  );

  assert.equal((await link.step({ do: 'switch', version: '1.1.0' })).why, 'version 1.1.0 has not arrived here');
  mkdirSync(path.join(machine.home, 'versions/1.1.0'));
  const late = await link.step({ do: 'switch', version: '1.1.0' });
  const why = 'chrome/Default did not switch: it is not ready to switch';
  assert.deepEqual([late.ok, late.why, late.version], [false, why, '1.0.0']);
  // The one that had promised is told that nothing comes of it.
  assert.deepEqual([steps(one).slice(-2), steps(two).slice(-2)], Array(2).fill(['switch', 'release']));
});

test('the connection of an update ends while scripts wait: they go on at once', { timeout: 10_000 }, async (t) => {
  const machine = await install('mac', OLD);
  const program = await startStandIn({ ...machine, version: '1.0.0' });
  t.after(() => program.close());
  const [starts = '', ...rest] = tabctl(machine, 'serve');
  const serve = spawn(starts, rest, { stdio: ['pipe', 'pipe', 'inherit'] });
  const released = new Promise<Ask>((done) => program.onAsk((one) => one.ask === 'release' && done(one)));
  serve.stdin.write(`${JSON.stringify({ n: 1, step: { do: 'hold', forMs: 1000, update: 'mine' } })}\n`);
  const [said] = (await once(serve.stdout, 'data')) as [Buffer];
  assert.match(String(said), /"ok":true/);
  assert.deepEqual(steps(program), ['hold']);
  serve.stdin.end();
  // For that update only: another one may hold them by now.
  assert.deepEqual(await released, { ask: 'release', update: 'mine' });
});

test('the browser and the version in use have another extension, as after a power cut: put right by the program that starts', async () => {
  const machine = await install('mac', OLD);
  const repair = pathToFileURL(path.join(machine.home, 'versions/1.0.0/src/program/update/repair.ts')).href;
  const script = `import(${JSON.stringify(repair)}).then(async (it) => console.log(await it.checkExtension()))`;
  const check = async () => {
    const env = { ...process.env, TABCTL_HOME: machine.home };
    return (await run(process.execPath, ['--input-type=module', '-e', script], { env })).stdout.trim();
  };
  const worker = path.join(machine.home, 'extension/worker.js');
  assert.equal(await check(), 'right');

  const replace = (file: string, text: string) => {
    rmSync(file);
    writeFileSync(file, text);
  };
  replace(worker, 'of the next version');
  assert.equal(await check(), 'load again');
  assert.equal(readFileSync(worker, 'utf8'), 'one');
  assert.equal(await check(), 'right');

  // An update is on its way, and this program was only started because it is not over.
  replace(worker, 'of the next version');
  const checking = check();
  replace(path.join(machine.home, 'current'), '1.1.0\n');
  assert.equal(await checking, 'other version');
  assert.equal(readFileSync(worker, 'utf8'), 'of the next version');
});

test('an update that was given up while a browser got ready: its scripts do not wait for nothing', async (t) => {
  const machine = await install('mac', OLD);
  const asked = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const program = await startStandIn({ ...machine, version: '1.0.0', getsReady: released.promise });
  program.onAsk((one) => (one.ask === 'hold' ? asked : released).resolve());
  const link = new Link('mac', tabctl(machine, 'serve'));
  t.after(async () => {
    link.close();
    await program.close();
  });
  const held = link.step({ do: 'hold', forMs: 1000 });
  await asked.promise;
  await link.step({ do: 'release' });
  await held;
  // One order to release may have come before the order to hold, so another one follows it.
  assert.deepEqual(steps(program), ['hold', 'release', 'release']);
});

test('a version from before ends its programs itself, and is told whether their browsers load another extension', async () => {
  const machine = await install('mac', OLD);
  const next = path.join(machine.home, 'versions', '1.2.0');
  const folder = await mkdtemp(path.join(tmpdir(), 'tabctl-'));
  await run('tar', ['-xf', release('1.2.0', 'two'), '-C', folder]);
  cpSync(path.join(folder, 'tabctl-1.2.0'), next, { recursive: true });
  const takeOver = async () => {
    const env = { ...process.env, TABCTL_HOME: machine.home };
    const { stdout } = await run(process.execPath, [path.join(next, 'src/command/main.ts'), 'take-over'], { env });
    return JSON.parse(stdout) as unknown;
  };
  assert.deepEqual(await takeOver(), { extensionChanged: true });
  assert.equal(current(machine), '1.2.0\n');
  assert.deepEqual(await takeOver(), { extensionChanged: false });
});
