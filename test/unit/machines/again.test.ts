// Scripts that did not run yet, and names that could mean several things.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { beganNow } from '../../../src/os/leftover.ts';
import type { Run } from '../../../src/shared/reach.ts';
import type { Answer } from '../../../src/shared/wire.ts';
import { newMachine, noWay, repository, serveCommand, startHarness } from './connector.ts';
import type { Machine } from './connector.ts';
import { replaceNow, startStandIn } from './stand-in.ts';
import type { Options, StandIn } from './stand-in.ts';

async function start(t: TestContext, machine: Machine, ...programs: readonly Omit<Options, 'home'>[]) {
  const running: StandIn[] = [];
  for (const options of programs) running.push(await startStandIn({ ...machine, ...options }));
  const harness = await startHarness(machine);
  t.after(async () => {
    await harness.close();
    await Promise.all(running.map((program) => program.close()));
  });
  return { harness, running };
}

test('a browser that is coming back: the script waits, keeps its number and runs once', async (t) => {
  const numbers: string[] = [];
  const { harness } = await start(t, newMachine('mac'), {
    once: false,
    run: ({ job }): Answer => {
      numbers.push(job);
      return numbers.length < 4 ? { ok: false, parts: [], again: 'starting' } : { ok: true, parts: [{ text: 'ran' }] };
    },
  });
  assert.equal((await harness.call({ code: 'x' })).text, 'ran');
  assert.equal(numbers.length, 4);
  assert.equal(new Set(numbers).size, 1);
});

test('an update in between: a script that waited is sent by the new version, under its number', async (t) => {
  const machine = newMachine('mac');
  // A new version is a folder of its own with its own number.
  const next = path.join(machine.home, 'versions/9.9.9');
  mkdirSync(next);
  cpSync(path.join(repository, 'src'), path.join(next, 'src'), { recursive: true });
  writeFileSync(path.join(next, 'package.json'), JSON.stringify({ version: '9.9.9' }));

  const before = await startStandIn({
    ...machine,
    once: false,
    run: (): Answer => ({ ok: false, parts: [], again: 'updating' }),
  });
  const harness = await startHarness(machine);
  t.after(() => harness.close());
  let after: StandIn | undefined;
  t.after(() => after?.close());
  let switching: Promise<void> | undefined;
  before.onAsk(() => {
    switching ??= (async () => {
      after = await startStandIn({ ...machine, version: '9.9.9' });
      replaceNow(path.join(machine.home, 'current'), '9.9.9\n');
      await before.close();
    })();
  });
  assert.equal((await harness.call({ code: 'x' })).text, 'ran x');
  await switching;
  assert.ok(after);
  assert.equal(new Set(before.asked.map((ask) => ask.ask === 'run' && ask.job)).size, 1);
  assert.deepEqual(after.ran(), before.ran().slice(0, 1));
});

/** A program that is killed when a script comes. Its file stays, as after any crash. */
async function killed(t: TestContext, machine: Machine, browserRun: Run) {
  const arrived = Promise.withResolvers<void>();
  const program = await startStandIn({
    ...machine,
    browserRun,
    run: () => {
      void program.close();
      arrived.resolve();
      throw new Error('killed');
    },
  });
  const harness = await startHarness(machine);
  t.after(() => harness.close());
  return { harness, arrived: arrived.promise };
}

test('the program is killed and its browser runs: the script waits for the next one, also on a busy computer', async (t) => {
  const machine = newMachine('mac');
  const { harness, arrived } = await killed(t, machine, { pid: process.pid, began: beganNow() });
  const said = harness.call({ code: 'x' });
  await arrived;
  // Longer than anybody waits who does not know that the browser runs.
  await sleep(9000);
  const next = await startStandIn(machine);
  t.after(() => next.close());
  assert.equal((await said).text, 'ran x');
  assert.equal(next.ran().length, 1);
});

test('the program is killed with its browser: that is said at once', { timeout: 7000 }, async (t) => {
  // Another process has its number by now.
  const { harness } = await killed(t, newMachine('mac'), { pid: process.pid, began: beganNow() - 60_000 });
  const { text } = await harness.call({ code: 'x' });
  assert.match(text, /^\[tabctl \w+\] mac\/chrome closed before the answer of your script came\..*mac\/chrome\/job-/);
});

// Elsewhere browsers are not looked for in the path.
test('scripts that find their browser closed open it once', { skip: process.platform !== 'linux' }, async (t) => {
  const machine = newMachine('mac');
  await (await startStandIn(machine)).close();
  rmSync(path.join(machine.home, 'run'), { recursive: true });
  const opened = path.join(machine.home, 'opened');
  const program = path.join(machine.home, 'google-chrome-stable');
  writeFileSync(program, `#!/bin/sh\necho opened >> '${opened}'\n`, { mode: 0o755 });
  const harness = await startHarness(machine, { PATH: `${machine.home}:${process.env['PATH']}` });
  t.after(() => harness.close());
  const first = harness.call({ code: 'first' });
  while (!existsSync(opened)) await sleep(20);
  // It is on its way, and nothing says yet that it runs.
  const second = harness.call({ code: 'second' });
  await sleep(500);
  const browser = await startStandIn(machine);
  t.after(() => browser.close());
  assert.deepEqual([(await first).text, (await second).text], ['ran first', 'ran second']);
  assert.equal(readFileSync(opened, 'utf8'), 'opened\n');
});

test('an answer that is collected during an update comes from the next version, and a job is stopped there', async (t) => {
  let left = 0;
  const { harness, running } = await start(t, newMachine('mac'), { switching: () => left-- > 0 });
  await harness.call({ code: 'x' });
  const [job] = running[0]?.ran() ?? [];
  left = 2;
  assert.equal((await harness.call({ job: `mac/job-${job}` })).text, 'ran x');
  left = 2;
  assert.match((await harness.call({ stop: `mac/job-${job}` })).text, /stopped/);
  const asked = running[0]?.asked.map((one) => one.ask) ?? [];
  assert.deepEqual([...new Set(asked)], ['run', 'collect', 'stop']);
  assert.equal(asked.length, 7);
});

test('two profiles: a short name of a tab runs nothing and gives the full ones, old names still work', async (t) => {
  const { harness, running } = await start(
    t,
    newMachine('mac'),
    { profile: 'a', labels: ['Person 1', 'Work'], run: () => ({ ok: true, parts: [{ text: 'work' }] }) },
    { profile: 'b', labels: ['Home'], run: () => ({ ok: true, parts: [{ text: 'home' }] }) },
  );
  for (const tab of ['mac/chrome:812', '812', '[chrome:812 "Inbox"]']) {
    const { text, isError } = await harness.call({ code: 'x', tab });
    assert.equal(isError, true);
    assert.match(text, /did not run\..*full name: mac\/chrome\/Work:812, mac\/chrome\/Home:812/);
  }
  assert.deepEqual(
    running.map((program) => program.ran().length),
    [0, 0],
  );
  assert.equal((await harness.call({ code: 'x', tab: 'mac/chrome/Work:812' })).text, 'work');
  assert.equal((await harness.call({ code: 'x', tab: '[mac/chrome/Person 1:812 "Inbox"]' })).text, 'work');
  assert.equal((await harness.call({ code: 'x', tab: 'mac/chrome/Home:812' })).text, 'home');
  const [asked] = running[1]?.asked ?? [];
  assert.ok(asked?.ask === 'run');
  assert.deepEqual([asked.at, asked.tab], ['mac/chrome/Home', '812']);
});

test('several machines: a tab without its machine is never guessed, a job is found anywhere', async (t) => {
  const far = newMachine('pc');
  const there = await startStandIn(far);
  t.after(() => there.close());
  const { harness, running } = await start(t, newMachine('mac', { pc: serveCommand(far) }), {});

  const { text } = await harness.call({ code: 'x', tab: '812' });
  assert.match(text, /did not run\..*full name: mac\/chrome:812, pc\/chrome:812/);
  const [first] = running;
  assert.deepEqual([first?.ran(), there.ran()], [[], []]);

  assert.equal((await harness.call({ code: 'x', on: 'pc/firefox' })).isError, true);
  assert.deepEqual([first?.ran(), there.ran()], [[], []]);
  await harness.call({ code: 'x', on: 'pc/chrome' });
  const [job = ''] = there.ran();
  assert.equal((await harness.call({ job: `job-${job}` })).text, 'ran x');
  assert.equal((await harness.call({ job })).text, 'ran x');
  assert.match((await harness.call({ stop: `pc/chrome/job-${job}` })).text, /\] stopped/);
  assert.match((await harness.call({ job: 'list' })).text, new RegExp(`\\] pc/chrome/job-${job}`));
  const none = await harness.call({ job: 'mac/job-zzzz' });
  assert.equal(none.isError, true);
  assert.match(none.text, /There is no job mac\/job-zzzz/);
});

test('the jobs of a browser that is closed are listed, on each machine, and one that cannot be asked is named', async (t) => {
  const [far, off] = [newMachine('pc'), noWay('it is asleep')];
  const near = newMachine('mac', { pc: serveCommand(far), laptop: off });
  const now = Date.now();
  const about = { since: now - 60_000, notes: [{ text: 'first step' }] };
  const kept: readonly (readonly [Machine, string, object])[] = [
    [near, 'done22', { ...about, stage: 'finished', at: now - 50_000, answer: { ok: true, notes: [], tabs: [812] } }],
    [near, 'cut222', { ...about, stage: 'begun' }],
    [near, 'old222', { ...about, stage: 'finished', at: now - 25 * 3600_000 }],
    [far, 'far222', { ...about, stage: 'failed', at: now - 50_000 }],
  ];
  // Of the browser on this machine another program has the port by now.
  const other = createServer((socket) => socket.on('error', () => {}).end('hello\n')).listen(0, '127.0.0.1');
  t.after(() => other.close());
  await once(other, 'listening');
  for (const machine of [near, far]) {
    await (await startStandIn(machine)).close();
    mkdirSync(path.join(machine.home, 'jobs/p1'), { recursive: true });
  }
  const run = path.join(near.home, 'run/p1.json');
  const { port } = other.address() as AddressInfo;
  writeFileSync(run, JSON.stringify({ ...(JSON.parse(readFileSync(run, 'utf8')) as object), port }));
  for (const [machine, job, text] of kept)
    writeFileSync(path.join(machine.home, 'jobs/p1', `${job}.json`), JSON.stringify(text));

  const { harness } = await start(t, near);
  const { text } = await harness.call({ job: 'list' });
  assert.match(
    text,
    /mac\/chrome\/job-done22: finished, started \d+ seconds ago, tabs mac\/chrome:812, last note: "first step"/,
  );
  assert.match(text, /mac\/chrome\/job-cut222: lost in a restart/);
  assert.match(text, /pc\/chrome\/job-far222: failed/);
  assert.match(text, /laptop could not be asked: "it is asleep"/);
  assert.doesNotMatch(text, /old222|no jobs/);
  const alone = newMachine('desk', { laptop: off });
  const { text: none } = await (await start(t, alone)).harness.call({ job: 'list' });
  assert.match(none, /laptop could not be asked/);
  assert.doesNotMatch(none, /no jobs/);
});

test('inside WSL, scripts start in the browser of its Windows', async (t) => {
  const far = newMachine('pc');
  const there = await startStandIn(far);
  t.after(() => there.close());
  const wsl = newMachine('wsl', { pc: serveCommand(far) });
  const config = JSON.parse(readFileSync(path.join(wsl.home, 'config.json'), 'utf8')) as object;
  writeFileSync(path.join(wsl.home, 'config.json'), JSON.stringify({ ...config, start: 'pc/old-browser' }));
  const { harness } = await start(t, wsl);
  assert.equal((await harness.call({ code: 'x' })).text, 'ran x');
  assert.equal(there.ran().length, 1);
  const { tools } = await harness.client.listTools();
  assert.match(tools[0]?.description ?? '', /\[pc\/chrome:812 "Inbox"\]/);
});

test('what cannot be done is said, with what can', async (t) => {
  const { harness } = await start(t, newMachine('mac'));
  const refusals: readonly (readonly [Record<string, unknown>, RegExp])[] = [
    [{ code: 'x' }, /No browser on mac has tabctl's extension yet.*[\\/]bin[\\/]tabctl(\.cmd)?'? setup$/],
    [{ code: 'x', on: 'firefox' }, /"firefox" is not the name of a browser.*"mac\/chrome"/],
    [{ code: 'x', on: 'laptop/chrome' }, /"laptop\/chrome" is not the name of a browser.*Machines: mac\./],
    [{ code: 'x', tab: 'inbox' }, /did not run\. "inbox" is not the name of a tab/],
    [{}, /there was no script/],
    [{ code: '', tab: '', files: [] }, /there was no script/],
    [{ job: 'the last one' }, /is not the name of a job/],
  ];
  for (const [input, words] of refusals) {
    const { text, isError } = await harness.call(input);
    assert.match(text, words);
    assert.match(text, /^\[tabctl \w{5}\] /);
    assert.equal(isError, true);
  }
});

test(
  'interrupting a harness stops its script, also on another machine, and no other',
  { timeout: 20_000 },
  async (t) => {
    const ended = Promise.withResolvers<Answer>();
    t.after(() => ended.resolve({ ok: false, parts: [] }));
    const arrived = Promise.withResolvers<string>();
    const stopped = Promise.withResolvers<string>();
    const far = newMachine('pc');
    const there = await startStandIn({
      ...far,
      run: ({ code }) => (code === 'long' ? ended.promise : { ok: true, parts: [{ text: 'ran' }] }),
    });
    t.after(() => there.close());
    const { harness } = await start(t, newMachine('mac', { pc: serveCommand(far) }));
    const control = new AbortController();
    there.onAsk((ask) => {
      if (ask.ask === 'run' && ask.code === 'long') arrived.resolve(ask.call);
      if (ask.ask !== 'interrupt') return;
      stopped.resolve(ask.call);
      ended.resolve({ ok: false, parts: [] });
    });
    const running = harness.call({ code: 'long', on: 'pc' }, control.signal).catch(() => 'interrupted');
    const id = await arrived.promise;
    control.abort();
    assert.equal(await running, 'interrupted');
    assert.equal(await stopped.promise, id);
    assert.equal((await harness.call({ code: 'next', on: 'pc' })).text, 'ran');
  },
);

test('the person interrupts while a script waits to be sent again: it does not run', async (t) => {
  const interrupt = new AbortController();
  let sent = 0;
  const { harness, running } = await start(t, newMachine('mac'), {
    once: false,
    run: (): Answer => {
      sent += 1;
      // The answer is on its way back by then.
      setTimeout(() => interrupt.abort(), 100);
      return { ok: false, parts: [], again: 'updating' };
    },
  });
  await assert.rejects(harness.call({ code: 'x' }, interrupt.signal));
  await sleep(1000);
  assert.equal(sent, 1);
  assert.equal(running[0]?.asked.filter(({ ask }) => ask === 'run').length, 1);
});

test('a job that never ran, and whoever sent it is gone: that is said, after a moment for sending it again', async (t) => {
  const { harness } = await start(t, newMachine('mac'), {
    collected: () => ({ ok: false, parts: [], again: 'starting', neverRan: true }),
  });
  const before = Date.now();
  const { text } = await harness.call({ job: 'mac/chrome/job-abc234' });
  assert.match(text, /Job mac\/chrome\/job-abc234 never ran, because .* send its script again\.$/);
  assert.ok(Date.now() - before < 10_000);
});
