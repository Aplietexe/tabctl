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
    ['pc/vivaldi', { is: 'browser', place: { machine: 'pc', browser: 'vivaldi' } }],
    ['pc', { is: 'browser', place: { machine: 'pc' } }],
    ['vivaldi', { is: 'browser', place: { browser: 'vivaldi' } }],
    ['laptop/chrome:812', undefined],
    ['laptop', undefined],
    ['firefox', undefined],
    ['pc/firefox', undefined],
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
    ['mac/chrome:812', 'mac/vivaldi', undefined],
    ['chrome:812', 'vivaldi', undefined],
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

const known = (profile: string, browser: 'chrome' | 'vivaldi', ...labels: string[]): Known => ({
  profile: profile as ProfileId,
  browser,
  labels,
  data: `/${browser}`,
  folder: profile,
});
const WORK = known('a', 'chrome', 'Person 1', 'Work');
const HOME = known('b', 'chrome', 'Home');
const VIVALDI = known('c', 'vivaldi', 'Me');
const ALL = [WORK, HOME, VIVALDI];

test('a tab is only in the browser that was named, or the choice is given back', () => {
  assert.deepEqual(exactly({ browser: 'chrome', profile: 'Work' }, ALL), { is: 'one', profile: WORK });
  assert.deepEqual(exactly({ browser: 'chrome', profile: 'Person 1' }, ALL), { is: 'one', profile: WORK });
  assert.deepEqual(exactly({ browser: 'vivaldi' }, ALL), { is: 'one', profile: VIVALDI });
  assert.deepEqual(exactly({ browser: 'chrome' }, ALL), { is: 'several', names: ['chrome/Work', 'chrome/Home'] });
  assert.deepEqual(exactly({}, ALL), { is: 'several', names: ['chrome/Work', 'chrome/Home', 'vivaldi'] });
  assert.deepEqual(exactly({ browser: 'chrome', profile: 'Wor' }, ALL).is, 'none');
  assert.deepEqual(exactly({ browser: 'vivaldi' }, [WORK]), { is: 'none', names: ['chrome'] });
});

test('a new tab starts in the default browser, in the profile used last', () => {
  const lastUsed = (one: Known) => [WORK, HOME, VIVALDI].indexOf(one) + 1;
  const start = (...args: Parameters<typeof best>) => {
    const choice = best(...args);
    return choice.is === 'one' ? choice.profile : choice;
  };
  assert.equal(start({}, ALL, 'chrome', lastUsed), HOME);
  assert.equal(start({}, ALL, 'vivaldi', lastUsed), VIVALDI);
  assert.equal(start({ browser: 'chrome' }, ALL, 'vivaldi', lastUsed), HOME);
  assert.equal(start({ browser: 'chrome', profile: 'Work' }, ALL, 'vivaldi', lastUsed), WORK);
  // The default one has no extension: another one is better than none.
  assert.equal(
    start({}, [WORK], 'vivaldi', () => 0),
    WORK,
  );
  assert.deepEqual(start({}, [], 'chrome', lastUsed), { is: 'none', names: [] });
});
