// Finding tabctl on another machine, and telling machines about each other.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { introduce, meet, parseMachine, reach } from '../../../src/command/meet.ts';
import { closeLinks } from '../../../src/connector/link.ts';
import { command } from '../../../src/shared/home.ts';
import { assertMode, newFolder, newMachine, noWay, repository, serveCommand } from './connector.ts';
import type { Machine } from './connector.ts';

const machinesOf = ({ home }: Machine) => JSON.parse(readFileSync(path.join(home, 'config.json'), 'utf8')).machines;
after(closeLinks);

test('a machine as a person writes it', () => {
  assert.deepEqual(parseMachine('pc=ssh pc'), ['pc', ['ssh', 'pc']]);
  assert.deepEqual(parseMachine(` mac=ssh -i "/a b/key" 'me@host' `), ['mac', ['ssh', '-i', '/a b/key', 'me@host']]);
  for (const wrong of ['pc', 'pc=', '=ssh pc', 'chrome=ssh pc', 'a/b=ssh pc', '812=ssh pc'])
    assert.throws(() => parseMachine(wrong), /is not a machine/, wrong);
});

test('tabctl is found on a machine with Windows too, and otherwise the first reason is given', async () => {
  const far = newMachine('pc');
  const file = path.join(newFolder('way'), 'ssh-pc.mjs');
  const main = path.join(repository, 'src/command/main.ts');
  writeFileSync(
    file,
    `if (process.argv[2].endsWith('.cmd')) {
      process.env.TABCTL_HOME = ${JSON.stringify(far.home)};
      process.argv.splice(1, 2, ${JSON.stringify(main)});
      await import(${JSON.stringify(pathToFileURL(main).href)});
    } else {
      console.error('not known: ' + process.argv[2]);
      process.exit(1);
    }`,
  );
  const way = [process.execPath, file];
  const command = [...way, '.tabctl\\bin\\tabctl.cmd', 'serve'];
  assert.deepEqual(await reach('pc', way), { name: 'pc', command, why: '' });
  const away = [process.execPath, '-e', `console.error(process.argv[1] + ' is away'); process.exit(1)`];
  assert.equal((await reach('pc', away)).why, '.tabctl/bin/tabctl is away');
});

test('each machine hears of all the others and keeps those that it reaches itself', async () => {
  const [mac, pc, box] = [newMachine('mac'), newMachine('pc'), newMachine('box')];
  const off = [...noWay('No route to host'), 'serve'];
  const machines = { pc: serveCommand(pc), box: serveCommand(box) };
  const config = { name: 'mac', machines };
  // Only the pc finds the way back.
  const strangers = await introduce(config, (from) => (from === 'pc' ? serveCommand(mac) : off));
  assert.deepEqual(strangers, [{ at: 'box', name: 'mac', why: 'No route to host' }]);
  assert.deepEqual(machinesOf(pc), { mac: serveCommand(mac), box: serveCommand(box) });
  assert.deepEqual(machinesOf(box), { pc: serveCommand(pc) });
  assertMode(path.join(box.home, 'config.json'), 0o600);
});

test('a way that works is kept, also when a machine is told of another one', async () => {
  const [mac, pc] = [newMachine('mac', { pc: noWay('') }), newMachine('pc')];
  process.env['TABCTL_HOME'] = mac.home;
  assert.match(command(), /bin[\\/]tabctl(\.cmd)?'?$/);
  await meet({ pc: serveCommand(pc), mac: ['me'], 'a/b': ['x'] });
  assert.deepEqual(machinesOf(mac), { pc: serveCommand(pc) });
  const [node = '', ...rest] = serveCommand(pc);
  for (const other of [
    [...noWay(''), 'serve'],
    [node, '--no-warnings', ...rest],
  ])
    await meet({ pc: other });
  assert.deepEqual(machinesOf(mac), { pc: serveCommand(pc) });
});
