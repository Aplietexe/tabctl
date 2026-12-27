import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isStill } from '../../../src/os/leftover.ts';
import { system } from '../../../src/os/system.ts';

test('the processes above are known again by when they began', async () => {
  const above = await system.lineage(process.pid);
  assert.equal(above[0]?.pid, process.pid);
  assert.deepEqual(
    await Promise.all(above.map((one) => isStill(one, system))),
    above.map(() => true),
  );
});
