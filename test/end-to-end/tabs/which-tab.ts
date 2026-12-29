// A script acts in the tab it was given and in no other, also among ten tabs with the same page. Each load of a page
// has a token of its own.
import { check, field, js, set } from '../support/checks.ts';
import { PATIENCE_MS } from '../../harness/patience.ts';
import { page } from '../support/site/kit.ts';
import { until } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';

export const whichTab = set('which-tab', {
  pages: {
    '/opens': (hit) =>
      page(
        'Opens',
        `<a id="link" target="_blank" href="/plain?child=${hit.query.get('n')}&k=${hit.k}">Another tab</a>`,
      ),
  },
  checks: [
    check('ten tabs with the same page: every click arrives in the one that was named', async (t) => {
      const url = t.page('/plain');
      const mine = await Promise.all([1, 2, 3, 4, 5].map(() => t.bench.person(url, { active: false })));
      const agents = await Promise.all([1, 2, 3, 4, 5].map(() => t.run(`await page.goto(${js(url)})`)));
      const prefix = agents[0]?.tab.replace(/\d+$/, '') ?? '';
      const used = [...agents.map((a) => a.tab), ...mine.slice(0, 2).map((id) => `${prefix}${id}`)];
      mine.slice(0, 2).forEach((id) => t.bench.noLongerUntouched(id));
      const tokens = await Promise.all(used.map(async (tab) => String(await t.witness.page(tab, 'TOKEN'))));
      t.is(new Set(tokens).size === 7, 'seven pages loaded for themselves', tokens);
      // A different number of clicks for each, all at the same time.
      const click = (n: number) => `for (let i = 0; i < ${n}; i++) await page.click('#count'); return 'done'`;
      const answers = await Promise.all(used.map((tab, i) => t.run(click(i + 1), { tab })));
      t.is(
        answers.every((a) => a.ok),
        'all ran',
        answers.filter((a) => !a.ok).map((a) => a.text),
      );
      await until('the last clicks to arrive', () => t.told('click').length >= 28);
      const counts = tokens.map((token) => t.told('click').filter((c) => c.token === token).length);
      t.is(counts.join() === '1,2,3,4,5,6,7', 'each page got its own clicks', counts);
      t.is(t.told('click').length === 28, 'and no other page got any', t.told('click').length);
    }),
    check('several agents wait for a new tab at once: each gets the one its own click opened', async (t) => {
      const one = async (n: number) => {
        const r = await t.run(`await page.goto(${js(t.page('/opens', { n }))});
          const [p] = await Promise.all([page.waitForEvent('popup'), page.click('#link')]);
          await p.click('#count');
          return 'child ' + new URL(p.url()).searchParams.get('child')`);
        t.is(new RegExp(`child ${n}\\b`).test(r.rest), `agent ${n} got its own`, r.text);
      };
      await Promise.all([1, 2, 3, 4, 5, 6].map(one));
      const loads = t.site.hits.filter((h) => h.k === t.k && h.query.has('child')).map((h) => h.query.get('child'));
      t.is(
        loads
          .map(Number)
          .toSorted((a, b) => a - b)
          .join() === '1,2,3,4,5,6',
        'every child was opened once',
        loads,
      );
    }),
    check('a tab that moved to another window is still the same one', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/plain'))})`);
      const home = await t.witness.tab(t.bench.persons[0]?.id ?? 0);
      const move = `chrome.tabs.move(${numberOf(r.tab)}, { windowId: ${home?.windowId}, index: -1 }).then(() => 1)`;
      await t.witness.browser(move);
      const again = await t.run(`await page.click('#count'); return 'clicked'`, { tab: r.tab });
      t.has(again.rest, /clicked/, 'it can be used');
      const clicks = await until('the click', () => (t.told('click').length > 0 ? t.told('click') : undefined));
      t.is(
        clicks.every((c) => field(c.data, 'real') === true),
        'with a real click',
        clicks,
      );
      t.is(t.site.loads.filter((l) => l.k === t.k).length === 1, 'in the page as it was', t.site.loads);
    }),
    check(
      'a tab of the person that the browser put to sleep wakes up: it is used, or the agent is told how',
      async (t) => {
        const mine = await t.bench.person(t.page('/plain'), { active: false });
        t.bench.noLongerUntouched(mine);
        const asleep = Number(await t.witness.browser(`chrome.tabs.discard(${mine}).then((x) => x.id)`));
        const place = (await t.run(`await page.goto(${js(t.page('/plain', { n: 1 }))})`)).tab.replace(/\d+$/, '');
        const tab = `${place}${asleep}`;
        const read = await t.run(`return page.innerText('#count')`, { tab });
        t.has(read.rest, /Count/, 'it can be read');
        const caught = await t.run(`await page.click('#count').catch(() => {}); return 'went on'`, { tab });
        const r = await t.run(`await page.click('#count'); return 'clicked'`, { tab });
        if (r.ok) {
          t.has(r.rest, /clicked/, 'it can be used');
          await until('the click', () => t.told('click').length > 0);
          return;
        }
        // Chrome draws such a tab only once the person has gone to it, and until then drops every click without a word.
        for (const { told } of [r, caught]) {
          t.has(told, /asleep|to sleep/, 'the agent is told why not, also when its script goes on');
          t.has(told, /open\(/, 'and what to do instead');
        }
        const again = await t.run(
          `const p = await open(${js(t.page('/plain'))}); await p.click('#count'); return 'done'`,
        );
        t.has(again.rest, /done/, 'which works');
        await until('the click', () => t.told('click').length > 0);
      },
    ),
    check('a page that opens another tab and closes it immediately', async (t) => {
      const openAndClose = `await page.evaluate(() => {
          window.child = window.open('about:blank', '_blank', 'popup');
          child.close();
        });
        await page.waitForFunction(() => child.closed)`;
      const r = await t.run(`await page.goto(${js(t.page('/plain'))}); ${openAndClose}; return page.title()`);
      t.is(r.ok && r.tabs.length === 1, 'only the opener remains', r.text);
      t.has(r.rest, /Plain/, 'the opener can still be read');
      t.has(r.told, /window .* has already closed/, 'the window closed while opening');
      t.hasNot(r.text, /Assertion error|opened a new tab/, 'no internal error or open tab');
      const failed = await t.run(`${openAndClose}; throw Error('Assertion error')`, { tab: r.tab });
      t.is(!failed.ok, 'an unrelated failure still fails the script', failed.text);
      t.has(failed.rest, /Assertion error/, 'the original error is visible');
      t.has(failed.told, /window .* has already closed/, 'the close is reported alongside the error');
    }),
    check('a page that opens another tab: the script can wait for it to load', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/opens', { n: 1 }))});
        const [p] = await Promise.all([page.waitForEvent('popup'), page.click('#link')]);
        await p.waitForLoadState('load', { timeout: ${PATIENCE_MS} }); return p.title()`);
      t.has(r.rest, /Plain/, 'it has loaded');
    }),
    check(
      'a page that opens another tab: the agent hears which, also when its script did not wait for it',
      async (t) => {
        const r = await t.run(`await page.goto(${js(t.page('/opens', { n: 1 }))}); await page.click('#link')`);
        const opened = (await t.witness.tabs()).find(({ url }) => url.includes('child=1') && url.includes(t.k));
        t.is(opened !== undefined, 'it is there', r.text);
        t.has(r.told, new RegExp(`opened a new tab: \\S+:${opened?.id}, at \\S+child=1`), 'its name and its address');
        const closed = await t.run(
          `await page.goto(${js(t.page('/opens', { n: 2 }))}); const [p] = await Promise.all([page.waitForEvent('popup'), page.click('#link')]); await p.close()`,
        );
        t.hasNot(closed.told, /opened a new tab|already closed/, 'nothing of one the script closed');
      },
    ),
  ],
});
