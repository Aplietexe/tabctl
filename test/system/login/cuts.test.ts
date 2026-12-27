// Chrome cuts tabctl's connection to a tab when another extension puts something of its own into the page, as password
// managers do. Whatever was just on its way may have been done or not. The login has to arrive all the same, and once.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TabId } from '../../../src/shared/names.ts';
import { type Session, until } from '../../harness/outside.ts';
import { IS_SLOW } from '../../harness/patience.ts';
import { ADA, oneWorld, SLOWER } from './start.ts';
import { form, html, LURE, USER } from './site.ts';
import { atEveryStep } from './steps.ts';

const here = oneWorld({
  // As text: a field for passwords brings the other extension by itself, always at the same step.
  '/shown': () => html('Sign in', form('/in', `${USER}<label>Password <input name="password"></label>`)),
  '/in': () => html('Welcome', '<p>3 new messages</p>'),
});

const cut = async (session: Session, name: string, tab: TabId): Promise<boolean> => {
  const { events } = here.agent;
  const before = events.length;
  // While Enter is on its way, the page may leave before the other extension sees anything.
  await session.run(LURE).catch((error: unknown) => {
    if (!here.site.isLeft(name)) throw error;
  });
  const isCut = (): boolean => events.slice(before).some((event) => event.on === 'cut' && event.tab === tab);
  await until('the browser cuts the connection', () => isCut() || here.site.isLeft(name));
  return isCut();
};

test('the connection is cut at every step of login()', { timeout: 240_000 * SLOWER }, () =>
  atEveryStep(here, { path: '/shown', run: cut }, async ({ step, at, name, done }) => {
    const sent = here.site.sent(name).map(({ fields }) => fields);
    // A browser that answers too late can take longer than login() waits. Then it has to say so.
    if (IS_SLOW && sent.length === 0) {
      assert.equal(done.error, 'nobody is signed in', done.text);
      assert.deepEqual(
        done.facts.map((fact) => fact.is),
        ['no answer'],
        done.text,
      );
      return;
    }
    assert.deepEqual(sent, [{ user: ADA.user, password: ADA.password }], `step ${step}, ${at}: ${done.text}`);
    assert.equal(done.error, undefined, done.text);
  }),
);

test('from any step on the tab answers nothing: that is said, in less than 30 s', { timeout: 240_000 * SLOWER }, () =>
  atEveryStep(here, { path: '/shown', run: async () => 'silent' }, async ({ step, at, done, took }) => {
    assert.equal(done.facts.length, 1, `step ${step}, ${at}: ${done.text}`);
    assert.ok(took < 30_000, `step ${step}, ${at}: ${took} ms`);
  }),
);
