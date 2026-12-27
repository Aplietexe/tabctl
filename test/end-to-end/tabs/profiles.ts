// One browser with two profiles. Each has its own cookies and its own names for tabs.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { attach } from '../support/cdp.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import type { Said } from '../support/agent.ts';
import type { Browser } from '../support/browser.ts';
import { until } from '../support/wait.ts';
import type { Witness } from '../support/witness.ts';

/** One program for the whole set: its two profiles, by the name an agent sees. */
interface Two {
  readonly main: string;
  readonly work: string;
  readonly witness: Witness;
  readonly browser: Browser;
}
let both: Promise<Two> | undefined;
const two = (t: Test): Promise<Two> =>
  (both ??= (async () => {
    const { witness, browser } = await t.bench.startProfile('Work', t.page('/person'));
    const at = (profile: string) => `here/${t.kind}/${profile}`;
    await until('the second profile', async () => (await t.run('return 1', { on: at('Work') })).ok, undefined, 500);
    return { main: at('Main'), work: at('Work'), witness, browser };
  })());

const who = (t: Test, name: string) =>
  t.run(
    `await page.goto(${js(t.page('/plain'))}); await page.evaluate((x) => { document.cookie = 'who=' + x + '; path=/' }, ${js(name)})`,
    { on: name },
  );
const cookie = `return page.evaluate(() => document.cookie)`;
const inWork = (r: Said) => r.tabs.some((x) => /\/Work:/.test(x));

async function rename(w: Witness, t: Test, to: string): Promise<void> {
  const id = Number(
    await w.browser(`chrome.tabs.create({ url: 'chrome://settings/manageProfile' }).then((x) => x.id)`),
  );
  await until('the settings', async () => (await w.tab(id))?.status === 'complete');
  const { targetInfos } = await t.bench.browser.cdp.send('Target.getTargets');
  const target = targetInfos.find((x) => x.type === 'page' && /settings\/manageProfile/.test(x.url));
  if (!target) throw new Error('no page of settings');
  const page = await attach(t.bench.browser.cdp, target.targetId);
  await page.evaluate(`chrome.send('setProfileName', [${js(to)}])`);
  await page.leave();
  await w.browser(`chrome.tabs.remove(${id}).then(() => 0)`);
}

export const profiles = set('profiles', {
  options: { atOnce: 1 },
  checks: [
    check('scripts at the same time, each in its own profile, and a tab’s name leads back there', async (t) => {
      const { main, work } = await two(t);
      const first = await Promise.all([main, work].map((name) => who(t, name)));
      t.is(
        first.every((r, i) => r.tab.startsWith(`${[main, work][i]}:`)),
        'the profile is part of the name',
        first.map((r) => r.told),
      );
      const [a, b] = await Promise.all(first.map((r) => t.run(cookie, { tab: r.tab })));
      t.is(/who=.*Main/.test(a?.rest ?? '') && /who=.*Work/.test(b?.rest ?? ''), 'each has its own cookies', [
        a?.rest,
        b?.rest,
      ]);
    }),
    check('a name that can mean two, or none: nothing runs, and it says which there are', async (t) => {
      const { main, work } = await two(t);
      const mine = await who(t, work);
      const ran = `await fetch(${js(`${t.site.url}/ran?k=${t.k}`)}); return 'ran'`;
      const without = await t.run(ran, { tab: mine.tab.replace('/Work', '') });
      const unknown = await t.run(ran, { on: `here/${t.kind}/Nobody` });
      for (const [r, what] of [
        [without, 'a tab without its profile'],
        [unknown, 'a profile there is not'],
      ] as const) {
        t.is(!r.ok, `${what} is refused`, r.text);
        t.is(
          [main, work].every((x) => r.told.includes(x.replace('here/', ''))),
          'and both names are given',
          r.told,
        );
      }
      t.is(t.hits('/ran').length === 0, 'none ran');
    }),
    check('a job of one is listed, collected and stopped from outside it', async (t) => {
      const { work } = await two(t);
      const agent = await t.agent();
      const running = agent.tryTo({
        on: work,
        code: `log('begun'); await page.goto(${js(t.page('/plain'))}); await page.evaluate(() => tell('begun')); await sleep(40_000); return 'the end'`,
      });
      await until('the script', () => t.told('begun').length > 0);
      const list = await t.ask({ job: 'list' });
      const job = /here\/\w+\/Work\/job-\w+/.exec(list.text)?.[0] ?? '';
      t.is(job !== '', 'it is in the list, with its profile', list.text);
      const stopped = await t.ask({ stop: job });
      t.has(stopped.text, /stopped|ended/i, 'it can be stopped');
      const said = await running;
      t.is(
        typeof said !== 'string' && /begun/.test(said.text) && !/the end/.test(said.rest),
        'its agent is told',
        said,
      );
    }),
    check('without a name, the profile that was used last', async (t) => {
      const { witness } = await two(t);
      for (const [w, isWork] of [
        [witness, true],
        [t.witness, false],
        [witness, true],
        [t.witness, false],
        [witness, true],
      ] as const) {
        const [tab] = (await w.tabs()).filter((x) => x.url.includes('/person'));
        await w.browser(`chrome.windows.update(${tab?.windowId}, { focused: true }).then(() => 0)`);
        await until('the window in front', () =>
          w.browser(`chrome.windows.get(${tab?.windowId}).then((x) => x.focused)`),
        );
        // The window was in front for this test a few milliseconds ago. Nobody asks an agent that fast, and the browser's own
        // note of it comes 10 s late.
        let r: Said | undefined;
        const runs = async () =>
          inWork((r = await t.run(`await page.goto(${js(t.page('/plain'))}); return 1`))) === isWork;
        const right = await until('a script to run there', runs, 6000).catch(() => false);
        t.is(right, `it runs in ${isWork ? 'Work' : 'Main'}`, r?.told);
      }
    }),
    check(
      'renamed: the names that agents have keep working',
      async (t) => {
        const { main } = await two(t);
        const mine = await who(t, main);
        await rename(t.witness, t, 'Renamed');
        const names = path.join(t.bench.browser.settings.folder, 'Local State');
        // A program that starts before that still sees the old name.
        await until(
          'the browser to write it down',
          () => readFileSync(names, 'utf8').includes('Renamed'),
          undefined,
          400,
        );
        const old = await t.run(cookie, { tab: mine.tab });
        t.has(old.rest, /who=/, 'the old name');
        // The program may look at names only when it starts.
        t.bench.product.killProgram();
        // The other profile may be there again first.
        await until(
          'the old name to work after the program was started again',
          async () => /who=/.test((await t.run(cookie, { tab: mine.tab })).rest),
          30_000,
          500,
        );
        const inside = await t.run(
          `const again = await tab(${js(mine.tab)}); const { url } = await chrome('tabs.get', ${js(mine.tab)}); return [again === page, url === page.url()].join()`,
          { tab: mine.tab },
        );
        t.has(inside.rest, /true,true/, 'the old name inside a script');
      },
      { alone: true, only: 'chrome' },
    ),
    check(
      'one is closed: the other goes on',
      async (t) => {
        const { main, work, browser } = await two(t);
        const other = await who(t, work);
        const mine = await who(t, main);
        await browser.end();
        const still = await t.run('return page.url()', { tab: mine.tab });
        t.is(still.ok, 'the first one still works', still.text);
        const gone = await t.run('return 1', { tab: other.tab });
        t.is(!gone.ok, 'a tab of the closed one is refused', gone.text);
      },
      { alone: true },
    ),
  ],
});
