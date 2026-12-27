// What belongs to no app is said twice, because browsers load nothing of the extension from `src`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { noApps } from '../../../src/page/own-world/apps.ts';

test('our script world and the extension leave the same addresses to the browser', () => {
  const extension = readFileSync(new URL('../../../extension/apps.ts', import.meta.url), 'utf8');
  assert.deepEqual(/'(http https [^']+)'/.exec(extension)?.[1]?.split(' '), noApps());
});
