// How the end-to-end checks of typing judge: a key that the person lost is not one that somebody else typed.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compare } from '../../end-to-end/person/typing.ts';

const TYPED = 'thequickbrownfoxjumpsoverthelazydog';
const CASES: Readonly<Record<string, readonly [arrived: string, lost: number, strange: string]>> = {
  'all arrived': [TYPED, 0, ''],
  'two lost close to each other': [TYPED.replace('quick', 'uik'), 2, ''],
  'the first and the last lost': [TYPED.slice(1, -1), 2, ''],
  'one arrived twice': [TYPED.replace('jump', 'juump'), 0, 'u'],
  'an agent typed there': [TYPED.replace('fox', 'fAGox'), 0, 'AG'],
  'an agent took the place of two': [TYPED.replace('brown', 'brAG'), 3, 'AG'],
  'nothing arrived': ['', TYPED.length, ''],
};
for (const [name, [arrived, lost, strange]] of Object.entries(CASES))
  void test(name, () => assert.deepEqual(compare(TYPED, arrived), { lost, strange }));
