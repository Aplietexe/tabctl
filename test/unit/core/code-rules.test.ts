import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mistakes } from '../../../scripts/code-rules.ts';

void test('the compiler and the linter keep clocks, chance, Node and browsers out of the core', async () => {
  assert.deepEqual(await mistakes(), []);
});
