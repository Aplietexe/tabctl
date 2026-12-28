import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { best, exactly } from '../../../src/connector/choose.ts';
import { parseWish } from '../../../src/connector/input.ts';
import type { Known } from '../../../src/os/profiles.ts';
import { parseName } from '../../../src/shared/names-in.ts';
import type { ProfileId } from '../../../src/shared/names.ts';

const MACHINES = ['mac', 'pc'];
const tab = (place: object, number: number) => ({ is: 'tab', place, tab: number });
const job = (place: object, name: string, had = 0) => ({ is: 'job', place, job: name, had });

test('names as agents write them', () => {
  const cases: readonly (readonly [string, object | undefined])[] = [
    ['mac/chrome:812', tab({ machine: 'mac', browser: 'chrome' }, 812)],
    ['[mac/chrome:812 "Inbox"]', tab({ machine: 'mac', browser: 'chrome' }, 812)],
    ['[mac/chrome:812]', tab({ machine: 'mac', browser: 'chrome' }, 812)],
    ['mac/chrome:812 "Inbox"', tab({ machine: 'mac', browser: 'chrome' }, 812)],
    [' Mac/Chrome:812 ', tab({ machine: 'mac', browser: 'chrome' }, 812)],
    ['chrome:812', tab({ browser: 'chrome' }, 812)],
    ['812', tab({}, 812)],
    ['pc/chrome/Work:812', tab({ machine: 'pc', browser: 'chrome', profile: 'Work' }, 812)],
    // A title can look like a name. The name is the first part.
    ['[mac/chrome:812 "see pc/chrome:99 "x"]', tab({ machine: 'mac', browser: 'chrome' }, 812)],
    ['[pc/chrome/Work: main:812 "Inbox"]', tab({ machine: 'pc', browser: 'chrome', profile: 'Work: main' }, 812)],
    ['pc/chrome/A/B:3', tab({ machine: 'pc', browser: 'chrome', profile: 'A/B' }, 3)],
    ['pc/chrome/Work (Profile 2):3', tab({ machine: 'pc', browser: 'chrome', profile: 'Work (Profile 2)' }, 3)],
    ['mac/chrome/job-57ab', job({ machine: 'mac', browser: 'chrome' }, '57ab')],
    ['mac/job-57ab', job({ machine: 'mac' }, '57ab')],
    ['job-57ab@3', job({}, '57ab', 3)],
    ['[pc/chrome/Work/job-57ab@12]', job({ machine: 'pc', browser: 'chrome', profile: 'Work' }, '57ab', 12)],
    ['pc/chrome', { is: 'browser', place: { machine: 'pc', browser: 'chrome' } }],
    ['pc', { is: 'browser', place: { machine: 'pc' } }],
    ['chrome', { is: 'browser', place: { browser: 'chrome' } }],
    ['laptop/chrome:812', undefined],
    ['laptop', undefined],
    ['firefox', undefined],
    ['pc/firefox', undefined],
    ['pc/firefox:812', undefined],
    ['firefox/job-57ab', undefined],
    ['', undefined],
    ['/', undefined],
  ];
  for (const [name, target] of cases) assert.deepEqual(parseName(name, MACHINES), target, name);
});

test('a name that was given out always comes back as the same tab, whatever the profile and the title are', async () => {
  const words = fc.string({ minLength: 1, maxLength: 20, unit: 'grapheme' }).filter((text) => text === text.trim());
  // What was given out has no quotes around a number in the name itself, but the title can have anything.
  const profile = words.filter((name) => !/(:\d+|job-\w+(@\d+)?)( |$)/.test(name));
  await fc.assert(
    fc.property(profile, fc.nat(), fc.string({ unit: 'grapheme' }), (name, number, title) => {
      const written = `pc/chrome/${name}:${number}`;
      const wanted = tab({ machine: 'pc', browser: 'chrome', profile: name }, number);
      assert.deepEqual(parseName(written, MACHINES), wanted);
      assert.deepEqual(parseName(`[${written} ${JSON.stringify(title)}]`, MACHINES), wanted);
    }),
  );
});

test('`on` beside `tab` completes its name, and two browsers are refused', async () => {
  const [mac, pc] = [
    { machine: 'mac', browser: 'chrome' },
    { machine: 'pc', browser: 'chrome' },
  ];
  const cases: readonly (readonly [tab: string, on: string, place: object | undefined])[] = [
    ['mac/chrome:812', 'mac/chrome', mac],
    ['[mac/chrome:812 "Inbox"]', ' Mac/Chrome ', mac],
    // Without a machine it is the one where scripts start.
    ['mac/chrome:812', 'chrome', mac],
    ['mac/chrome:812', 'mac', mac],
    ['812', 'pc/chrome', pc],
    ['812', 'chrome', { browser: 'chrome' }],
    ['pc/chrome/Work:812', 'pc/chrome', { ...pc, profile: 'Work' }],
    ['pc/chrome:812', 'pc/chrome/Work', { ...pc, profile: 'Work' }],
    ['mac/chrome:812', 'pc/chrome', undefined],
    ['pc/chrome:812', 'chrome', undefined],
    ['pc/chrome/Work:812', 'pc/chrome/Home', undefined],
  ];
  for (const [tab, on, place] of cases) {
    const wish = await parseWish({ code: '1', tab, on }, MACHINES);
    if (place) assert.deepEqual(wish, { do: 'run', place, tab: 812, code: '1', files: [] }, `${tab} on ${on}`);
    else assert.deepEqual(wish, { do: 'refuse', why: { about: 'call', is: 'two browsers', tab, on } });
  }
  const unknown = await parseWish({ code: '1', tab: 'mac/chrome:812', on: 'laptop/chrome' }, MACHINES);
  assert.ok(unknown.do === 'refuse' && unknown.why.is === 'no browser name');
});

const known = (profile: string, ...labels: string[]): Known => ({
  profile: profile as ProfileId,
  browser: 'chrome',
  labels,
});
const WORK = known('a', 'Person 1', 'Work');
const HOME = known('b', 'Home');
const ALL = [WORK, HOME];

test('a tab is only in the profile that was named, or the choice is given back', () => {
  assert.deepEqual(exactly({ profile: 'Work' }, ALL), { is: 'one', profile: WORK });
  assert.deepEqual(exactly({ profile: 'Person 1' }, ALL), { is: 'one', profile: WORK });
  assert.deepEqual(exactly({ browser: 'chrome' }, ALL), { is: 'several', names: ['chrome/Work', 'chrome/Home'] });
  assert.deepEqual(exactly({}, ALL), { is: 'several', names: ['chrome/Work', 'chrome/Home'] });
  assert.deepEqual(exactly({ profile: 'Wor' }, [WORK]), { is: 'none', names: ['chrome'] });
});

test('a new tab starts in the profile used last unless a profile was named', () => {
  const usedAt = (one: Known) => ALL.indexOf(one);
  assert.deepEqual(best({}, ALL, usedAt), { is: 'one', profile: HOME });
  assert.deepEqual(best({ profile: 'Work' }, ALL, usedAt), { is: 'one', profile: WORK });
  assert.deepEqual(best({}, [], usedAt), { is: 'none', names: [] });
});
