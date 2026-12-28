import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { newMachine, serveCommand, startHarness } from './connector.ts';
import { startStandIn } from './stand-in.ts';

test('a script runs in the browser of this machine and of another one', async (t) => {
  const far = newMachine('pc');
  const near = newMachine('mac', { pc: serveCommand(far) });
  const [here, there] = await Promise.all([startStandIn(near), startStandIn(far)]);
  const harness = await startHarness(near);
  t.after(async () => {
    await harness.close();
    await Promise.all([here.close(), there.close()]);
  });

  const one = await harness.call({ code: 'return 1' });
  assert.equal(one.text, 'ran return 1');
  assert.equal(one.isError, false);
  const two = await harness.call({ code: 'return "ñ€😀"', on: 'pc/chrome' });
  assert.equal(two.text, 'ran return "ñ€😀"');
  assert.deepEqual([here.ran().length, there.ran().length], [1, 1]);

  const instructions = harness.client.getInstructions() ?? '';
  assert.match(instructions, /signed-in Chrome/);
  const { tools } = await harness.client.listTools();
  assert.deepEqual(
    tools.map(({ name }) => name),
    ['browser'],
  );
  const guide = tools[0]?.description ?? '';
  assert.match(guide, /\[mac\/chrome:812 "Inbox"\]/);
  const words = `${instructions} ${guide}`.trim().split(/\s+/).length;
  assert.ok(words < 500, `the tool instructions have ${words} words`);
});

test('without a version that works, a harness still starts the connector, and the agent hears what repairs it', async (t) => {
  const machine = newMachine('pc');
  writeFileSync(path.join(machine.home, 'current'), '9.9.9\n');
  const harness = await startHarness(machine);
  t.after(() => harness.close());
  assert.equal(harness.client.getInstructions(), undefined);
  const said = await harness.client.callTool({ name: 'browser', arguments: { code: 'return 1' } });
  assert.equal(said.isError, true);
  assert.match(JSON.stringify(said.content), /tabctl setup/);
});
