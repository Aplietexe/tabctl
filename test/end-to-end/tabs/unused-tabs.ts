// Tabs that nobody uses are closed. Who comes back to one gets its page again, and the script does not run.
import { SLOWER } from '../../harness/patience.ts';
import type { Said } from '../support/agent.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { sleep, until } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';

/** About five seconds, instead of two hours. */
const SOON = 0.0015 * SLOWER;
const gone = (t: Test, tab: string) => until(`${tab} to close`, async () => !(await t.witness.tab(tab)), 60_000, 300);
/** The other tab that an answer names. */
const newName = (r: Said, old: string) =>
  [...r.told.matchAll(/[\w.-]+\/(?:chrome|vivaldi)(?:\/[^\s:"\]]+)?:\d+/g)].map(([x]) => x).find((x) => x !== old) ??
  '';
const makeSoon = (t: Test, path = '/state', more = '') =>
  t.run(`await page.goto(${js(t.page(path))}); ${more} await keep(page, ${SOON}); return 'left'`);
const visible = async (t: Test) => (await t.witness.tabs()).filter((x) => x.url.includes(t.k));

const visited = new Set<string>();

export const unusedTabs = set('unused-tabs', {
  options: { atOnce: 8 },
  pages: {
    '/state': page(
      'State',
      `${FILLER}<input id="text" aria-label="Text"><button id="act" onclick="tell('acted')">Act</button>`,
    ),
    '/login': page('Sign in', FILLER),
  },
  routes: {
    // The first time it is the account, later it sends the browser to the sign-in page.
    '/account': (hit, res) => {
      if (visited.has(hit.k)) return void res.writeHead(302, { location: `/login?k=${hit.k}` }).end();
      visited.add(hit.k);
      reply(res, 200, `<title>Account</title>${FILLER}`, 'text/html');
    },
  },
  checks: [
    check('it closes, and coming back opens the page again without running the script', async (t) => {
      const r = await makeSoon(t, '/state', `await page.fill('#text', 'not saved');`);
      await gone(t, r.tab);
      const loads = t.site.loads.filter((l) => l.k === t.k).length;
      const back = await t.run(`await page.click('#act'); return 'RAN IT'`, { tab: r.tab });
      t.hasNot(back.rest, /RAN IT/, 'the script did not run');
      t.has(back.told, /did not run/, 'and it says so');
      t.is(back.told.includes(r.tab), 'the old name', back.told);
      const next = newName(back, r.tab);
      t.is(numberOf(next) !== numberOf(r.tab) && !!(await t.witness.tab(next)), 'a new one that exists', back.told);
      t.has(back.told, new RegExp(`\\?k=${t.k}`), 'the address');
      t.has(back.told, /"State/, 'the title');
      t.is(t.site.loads.filter((l) => l.k === t.k).length === loads + 1, 'loaded once more');
      const on = await t.run(`await page.click('#act'); return page.inputValue('#text')`, { tab: next });
      t.is(on.ok && t.told('acted').length === 1, 'the new name works', on.text);
      const again = await t.run(`await page.click('#act'); return 'RAN IT'`, { tab: r.tab });
      t.hasNot(again.rest, /RAN IT/, 'the old name never runs a script again');
      t.is(newName(again, r.tab) === next, 'and leads to the same new tab', again.told);
      t.is(
        t.told('acted').length === 1 && (await visible(t)).length === 1,
        'nothing was done, no third tab',
        await visible(t),
      );
    }),
    check('halfway in a script: it stops there, and says so', async (t) => {
      const r = await makeSoon(t);
      await gone(t, r.tab);
      const half = await t.run(
        `const p = await open(${js(t.page('/plain'))}); await p.click('#count'); const q = await tab(${js(r.tab)}); await q.click('#act'); return 'RAN IT'`,
      );
      t.hasNot(half.rest, /RAN IT/, 'it did not go on');
      t.is(half.told.includes(r.tab) && !!newName(half, r.tab), 'both names', half.told);
      t.hasNot(half.told, /did not run/, 'it did run up to there, and is not said not to have');
      t.is(t.told('acted').length === 0 && t.told('says').length === 1, 'the first part happened, the rest did not');
    }),
    check('two scripts come back at the same moment: one new tab', async (t) => {
      const r = await makeSoon(t);
      await gone(t, r.tab);
      const both = await Promise.all(
        [t.agent(), t.agent()].map(async (a) => (await a).ask({ code: `return 'RAN IT'`, tab: r.tab })),
      );
      t.is(
        new Set(both.map((x) => newName(x, r.tab))).size === 1,
        'the same name',
        both.map((x) => x.told),
      );
      t.is((await visible(t)).length === 1, 'one tab', await visible(t));
    }),
    check(
      'the new tab closed too: the old name leads to the newest',
      async (t) => {
        const r = await makeSoon(t);
        await gone(t, r.tab);
        const second = newName(await t.run(`return 1`, { tab: r.tab }), r.tab);
        await t.run(`await keep(page, ${SOON})`, { tab: second });
        await gone(t, second);
        const back = await t.run(`return 'RAN IT'`, { tab: r.tab });
        t.hasNot(back.rest, /RAN IT/, 'no script runs');
        // The answer does not wait for a page that takes long, and until then the tab has no address.
        const some = async () => ((await visible(t)).length > 0 ? visible(t) : null);
        const open = await until('its page', some).catch(() => []);
        t.is(open.length === 1 && back.told.includes(String(open[0]?.id)), 'the message names the newest', {
          told: back.told,
          open,
        });
      },
      { within: 90_000 },
    ),
    check('the address leads elsewhere now: told', async (t) => {
      const code = `await page.goto(${js(t.page('/account'))}); await keep(page, ${SOON})`;
      const r = await t.run(code);
      await gone(t, r.tab);
      t.is(r.ok, 'it was left open', r.text);
      const back = await t.run(`return 'RAN IT'`, { tab: r.tab });
      t.has(back.told, /\/account\?k=/, 'the address when it closed');
      t.has(back.told, /\/login\?k=/, 'the one it leads to now');
      t.has(back.told, /"Sign in/, 'and its title');
    }),
    check('closed by the person or by a script: not opened again, the agent gets the address', async (t) => {
      const [a, b] = await Promise.all(
        [1, 2].map(() => t.run(`await page.goto(${js(t.page('/state'))}); return 'left'`)),
      );
      if (!a || !b) return;
      await t.witness.browser(`chrome.tabs.remove(${numberOf(a.tab)}).then(() => 0)`);
      await t.run(`await page.close()`, { tab: b.tab });
      for (const r of [a, b]) {
        const back = await t.run(`await page.click('#act'); return 'RAN IT'`, { tab: r.tab });
        t.hasNot(back.rest, /RAN IT/, 'no script runs');
        t.has(back.told, new RegExp(`/state\\?k=${t.k}`), 'the address');
      }
      t.is((await visible(t)).length === 0, 'no tab was opened', await visible(t));
    }),
    check('while a tab is used it stays, and the time begins anew', async (t) => {
      const r = await makeSoon(t);
      for (let i = 0; i < 5; i++) {
        await sleep(2500);
        const x = await t.run(`await page.click('#act')`, { tab: r.tab });
        t.is(x.ok, 'still there', x.text);
      }
      t.is(t.told('acted').length === 5, 'used five times', t.told('acted').length);
      const long = await t.run(
        `await page.goto(${js(t.page('/state'))}); await keep(page, ${SOON}); await sleep(15_000); await page.click('#act'); return 'at the end'`,
      );
      t.has(long.rest, /at the end/, 'also while one script runs for longer');
    }),
    check('kept for good, and tabs of the person, stay', async (t) => {
      const kept = await t.run(
        `await page.goto(${js(t.page('/state'))}); await keep(page, ${SOON}); await keep(page); return 'kept'`,
      );
      const id = await t.witness.open(t.page('/state', { of: 'person' }), { active: false });
      await t.run(
        `const p = await tab((await tabs()).find((x) => x.url.includes('of=person') && x.url.includes(${js(t.k)})).id); return p.title()`,
      );
      const other = await makeSoon(t);
      await gone(t, other.tab);
      await sleep(4000);
      t.is(!!(await t.witness.tab(kept.tab)), 'the kept one is there');
      t.is(!!(await t.witness.tab(id)), 'and the one of the person');
      await t.witness.browser(`chrome.tabs.remove(${id})`);
    }),
    check('store lasts until the tab closes', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/state'))}); store.list = [1, { two: 'zwei' }]; return 'stored'`,
      );
      const other = await t.agent();
      const same = await other.ask({ code: `return JSON.stringify(store)`, tab: r.tab });
      t.has(same.rest, /zwei/, 'another agent in the same tab has it');
      const elsewhere = await t.run(`return JSON.stringify(store)`);
      t.hasNot(elsewhere.rest, /zwei/, 'another tab does not');
    }),
  ],
});

/** The program's clock is moved: two hours pass in a moment. */
export const unusedTabsForHours = set('unused-tabs-for-hours', {
  options: { atOnce: 4, clock: true },
  pages: { '/state': page('State', FILLER) },
  checks: [
    check(
      'unused for less than 2 hours: it stays; for more: it closes, unless kept',
      async (t) => {
        const [plain, longer, good] = await Promise.all([
          t.run(`await page.goto(${js(t.page('/state', { n: 1 }))}); return 1`),
          t.run(`await page.goto(${js(t.page('/state', { n: 2 }))}); await keep(page, 5); return 1`),
          t.run(`await page.goto(${js(t.page('/state', { n: 3 }))}); await keep(page); return 1`),
        ]);
        t.bench.setClock(1.8 * 3600);
        await sleep(6000);
        t.is(!!(await t.witness.tab(plain.tab)), 'after 1.8 hours it is there');
        t.bench.setClock(2.1 * 3600);
        await gone(t, plain.tab);
        const back = await t.run(`return 'RAN IT'`, { tab: plain.tab });
        t.has(back.told, /2 hours/, 'the reason, as in the spec');
        t.is(!!(await t.witness.tab(longer.tab)) && !!(await t.witness.tab(good.tab)), 'the others are there');
        t.bench.setClock(5.2 * 3600);
        await gone(t, longer.tab);
        t.is(!!(await t.witness.tab(good.tab)), 'the one kept for good is there');
      },
      { within: 170_000 },
    ),
  ],
});
