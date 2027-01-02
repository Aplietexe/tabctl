// A person uses a screen of X11 as they like, and agents use Chrome meanwhile. Whatever the two do, and in whatever order,
// the screen has to be as if no agent were there. In browsers and with real window managers: test/end-to-end/person.
import { test } from 'node:test';
import { MANAGERS } from '../../harness/window-manager.ts';
import { howMany } from '../core/play.ts';
import { AGENTS, APPS, HELPER, PERSON, playFront } from './front-moves.ts';

const without = { ...PERSON, ...APPS, ...HELPER };
for (const manager of MANAGERS) {
  void test(`on ${manager} the screen of a person is as if no agent were there`, () =>
    playFront(manager, { ...without, ...AGENTS }, howMany(150), true));
  void test(`on ${manager} nothing changes while the helper runs and no agent works`, () =>
    playFront(manager, without, howMany(50), true));
}
