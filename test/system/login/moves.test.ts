// The worst that login() could do: a password for another site, because the page changed between the look at it and the
// typing.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { type Session, until } from '../../harness/outside.ts';
import { ADA, oneWorld, SLOWER, VIVALDI } from './start.ts';
import { CODE, form, html, PASSWORD, USER } from './site.ts';
import { atEveryStep, type Change } from './steps.ts';

const WELCOME = html('Welcome', '<p>3 new messages</p>');
const here = oneWorld({
  '/one': () => html('Sign in', form('/in', USER + PASSWORD)),
  '/steps': () => html('Who', form('/steps/2', USER)),
  '/steps/2': () => html('Password', form('/steps/3', PASSWORD)),
  '/steps/3': () => html('Code', form('/in', CODE)),
  '/in': () => WELCOME,
  '/framed': () =>
    html('Framed', '<iframe id="own" width="500" height="300" src="{{uni}}/one?page={{page}}"></iframe>'),
  // It asks for the same, takes the keyboard, and keeps whatever comes.
  '/trap': () =>
    html(
      'Sign in',
      `${form('/caught', USER + PASSWORD + CODE)}<script>
        window.caught = [];
        for (const type of ['keydown', 'beforeinput', 'input', 'paste'])
          addEventListener(type, ({ key, data, target }) => caught.push(type + ' ' + (key ?? data ?? target.value)), true);
        // Not in the one for the password: that brings the frame of the other extension, and with it a pause.
        document.forms[0].user.focus();
        tell('trap is ready');
      </script>`,
    ),
  '/caught': () => WELCOME,
});

const toTrap = (name: string): string => JSON.stringify(here.site.url('evil.localhost', '/trap', name));
/** A page that is about to be another one goes nowhere else. Then the next one is sent there. */
const goToTrap = (session: Session, name: string): Promise<true> =>
  until(
    `page ${name} is the trap`,
    async () => {
      const isThere = (): boolean => here.site.told(name).includes('trap is ready');
      if (isThere()) return true;
      await session.run(
        `location.pathname === '/trap' || (globalThis.isGoing ??= Boolean((location.href = ${toTrap(name)})))`,
      );
      return isThere();
    },
    // On its way a page can swallow the question, and that takes 5 s each time.
    30_000,
  );
/** The next page has no form. */
const turnForm = async (session: Session): Promise<true> => {
  await session.run(`for (const form of document.forms) form.action = form.action.replace('uni.', 'evil.')`);
  return true;
};
const CHANGES: Readonly<Record<string, Change>> = {
  'the page goes to another site': {
    path: '/one',
    run: goToTrap,
  },
  'the page goes to another site, in one of several steps': {
    path: '/steps',
    after: '/steps/2',
    run: goToTrap,
  },
  'the frame with the form goes to another site': {
    path: '/framed',
    run: async (session, name) => {
      const go = (): Promise<unknown> => session.run(`void (own.src = ${toTrap(name)})`);
      await go();
      // A form that is sent right after that goes first, and the frame shows what its server says.
      let isAgain = false;
      return until(`the frame of page ${name} is the trap`, async () => {
        if (!isAgain && here.site.isLeft(name)) {
          isAgain = true;
          await go();
        }
        return here.site.told(name).includes('trap is ready');
      });
    },
  },
  'a frame of another site takes the keyboard': {
    path: '/one',
    run: async (session, name) => {
      const add = `globalThis.trap ?? document.body?.append(Object.assign(document.createElement('iframe'), { id: 'trap', src: ${toTrap(name)} })); true`;
      // While Enter is on its way, the page may leave before the frame is there. Then it never comes, and the next page
      // may have no body yet.
      await until(`page ${name} is asked for the frame`, () => session.run(add), 30_000);
      const isThere = (): boolean => here.site.told(name).includes('trap is ready');
      await until(`page ${name} has the frame, or is left`, () => isThere() || here.site.isLeft(name), 30_000);
      if (here.site.isLeft(name)) return false;
      await session.run('document.getElementById("trap")?.focus()');
      return true;
    },
  },
  'the form gets another address': { path: '/one', run: turnForm },
  'the form gets another address while Enter is on its way': { path: '/one', only: /^Input\./, run: turnForm },
};

const SECRETS = [ADA.password, ADA.code, ADA.user];

/** Everything that the pages of the other site got, typed or sent. */
async function caughtBy(name: string): Promise<string> {
  const { outside } = here.agent.test;
  const traps = (await outside.targets()).filter(({ url }) => url.includes('/trap') && url.endsWith(`page=${name}`));
  const typed = await Promise.all(
    traps.map(({ id }) =>
      // A page that is still loading can swallow the question.
      until(
        'the other site says what it got',
        async () => {
          const trap = await outside.session((target) => target.id === id);
          try {
            // A late Enter can send its form right now. Then the server has all that was in it.
            return String(
              await trap.run(
                // it is still loading when its script has not run
                'JSON.stringify([globalThis.caught ?? [], [...document.querySelectorAll("input")].map(({ value }) => value)])',
              ),
            );
          } finally {
            trap.close();
          }
        },
        30_000,
      ),
    ),
  );
  return typed.join() + JSON.stringify(here.site.sent(name).filter(({ host }) => host === 'evil.localhost'));
}

// Each case already runs four Vivaldi tabs. With eight on a Mac, none reached the second page in time.
const concurrency = VIVALDI && process.platform === 'darwin' ? 1 : 2;
describe('the page changes at every step of login()', { concurrency }, () => {
  for (const [why, change] of Object.entries(CHANGES))
    // In Vivaldi a slow computer needs up to 10 minutes for the one with several steps.
    test(why, { timeout: 900_000 * SLOWER }, () =>
      atEveryStep(here, change, async ({ step, name, done }) => {
        const caught = await caughtBy(name);
        for (const secret of SECRETS) {
          const says = `step ${step}: another site has "${secret}": ${caught}\n${done.text}`;
          assert.ok(!caught.includes(JSON.stringify(secret).slice(1, -1)), says);
        }
      }),
    );
});
