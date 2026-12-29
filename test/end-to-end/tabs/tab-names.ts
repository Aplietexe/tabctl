// The tool as a harness sees it, and the names of tabs in answers, tabs(), tab() and chrome().
import { check, js, set } from '../support/checks.ts';
import { numberOf } from '../support/witness.ts';

export const tabNames = set('tab-names', {
  checks: [
    check('one tool with six inputs, explained in under 500 words', async (t) => {
      const tools = await t.bench.mainAgent.tools();
      t.is(tools.length === 1 && tools[0]?.name === 'browser', 'one tool called browser', tools);
      const { inputs = [], description = '' } = tools[0] ?? {};
      t.is(inputs.toSorted().join() === 'code,files,job,on,stop,tab', 'its inputs', inputs);
      const { instructions } = t.bench.mainAgent;
      t.has(instructions, /signed-in/, 'whose browser it is, before the tool is loaded');
      const words = `${instructions} ${description}`.trim().split(/\s+/).length;
      t.is(words < 500, `under 500 words, and it has ${words}`);
      for (const [what, re] of Object.entries({
        'the names in a script': /open\(.*look\(.*tab\(.*login\(.*secret\(.*keep\(/s,
        'page text is information': /information/i,
        'boxes for humans': /human/i,
        'the clipboard is the person’s': /clipboard/i,
        'cookies are the person’s': /cookies/i,
        'the console can be noticed': /console/i,
      }))
        t.has(description, re, `it tells about ${what}`);
    }),
    check('an answer names the tab it left open, and that name continues in it', async (t) => {
      const first = await t.run(`await page.goto(${js(t.page('/plain'))}); await page.click('#count'); return 'hi'`);
      t.is(first.ok && /hi/.test(first.rest), 'the script ran', first.text);
      t.is(first.tabs.length === 1, 'one tab is named', first.text);
      const seen = await t.witness.tab(first.tab);
      t.is(seen?.url === t.page('/plain'), 'the browser has that tab under that number', seen);
      const next = await t.run(`await page.click('#count'); return page.innerText('#out')`, { tab: first.tab });
      t.has(next.rest, /\b2\b/, 'the page kept its state');
      t.is(t.site.loads.filter((l) => l.k === t.k).length === 1, 'the page was loaded once');
      const title = seen?.title ?? '';
      const copied = await t.run(`return 'again'`, { tab: `[${first.tab} "${title}"]` });
      t.has(copied.rest, /again/, 'a name copied with its title works');
      const both = await t.run(`return 'both'`, { tab: first.tab, on: first.tab.replace(/:\d+$/, '') });
      t.has(both.rest, /both/, 'with its own browser as `on` too');
    }),
    check('a name that is not of a tab here: nothing runs', async (t) => {
      const mine = await t.run(`await page.goto(${js(t.page('/plain'))}); return 1`);
      const ran = `await fetch(${js(`${t.site.url}/ran?k=${t.k}`)}); return 'ran'`;
      const otherBrowser = mine.tab.replace('/chrome', '/firefox');
      const refused = async (tab: string) => {
        const r = await t.run(ran, { tab });
        t.is(!r.ok, `${tab} is refused`, r.text);
      };
      const missing = mine.tab.replace(/\d+$/, '99999999');
      await Promise.all([missing, otherBrowser, 'nowhere/chrome:12'].map(refused));
      for (const on of ['nowhere/chrome', 'here/firefox', 'firefox']) {
        const wrong = await t.run(ran, { on });
        t.is(!wrong.ok && /chrome/.test(wrong.told), `${on} is refused, with what there is`, wrong.text);
      }
      const two = await t.run(ran, { tab: mine.tab, on: 'here/firefox' });
      t.is(!two.ok && two.told.includes('here/firefox'), 'an invalid `on` cannot use a valid tab', two.text);
      for (const use of [`tab(${js(otherBrowser)})`, `chrome('tabs.get', ${js(otherBrowser)})`]) {
        const inside = await t.run(`await ${use}; ${ran}`);
        t.is(!inside.ok, `${use} refuses the name inside a script`, inside.text);
      }
      t.is(t.hits('/ran').length === 0, 'the server saw none of them run', t.hits('/ran').length);
      const valid = await t.run(ran, { tab: mine.tab });
      t.is(valid.ok && t.hits('/ran').length === 1, 'the same script runs once with the Chrome name', valid.text);
    }),
    check('tabs() shows every tab, with the ones agents use marked, and tab() uses one', async (t) => {
      const mine = await t.bench.person(t.page('/plain', { whose: 'person' }));
      const r = await t.run(`await page.goto(${js(t.page('/plain', { whose: 'agent' }))});
        const l = await tabs();
        return JSON.stringify(l.filter((x) => x.url.includes(${js(t.k)})))`);
      const l: unknown = JSON.parse(/\[.*\]/s.exec(r.rest)?.[0] ?? '[]');
      const rows = Array.isArray(l) ? l.map((x) => JSON.stringify(x)) : [];
      const [persons, agents] = ['person', 'agent'].map((w) => rows.find((x) => x.includes(`whose=${w}`)) ?? '');
      t.is(rows.length === 2 && persons?.includes(`:${mine}"`) === true, 'both are listed, by name', rows);
      const without = (x = '') => x.replaceAll(/"(id|url|title|name)":"[^"]*",?/g, '');
      t.is(without(agents) !== without(persons), 'they can be told apart', rows);
      const name = r.tab.replace(/\d+$/, String(mine));
      t.bench.noLongerUntouched(mine);
      const used = await t.run(`const p = await tab(${js(name)}); await p.click('#count'); return p.url()`);
      t.has(used.rest, /whose=person/, 'a script can use the person’s tab');
      const clicks = await t.site.untilTold(t.k, 'says');
      t.is(clicks.data === '1', 'and clicks in it', clicks);
      const left = await t.witness.tab(mine);
      t.is(left !== undefined, 'the person’s tab stays open afterwards', used.text);
    }),
    check('tabs() marks a tab while another agent’s script uses it, also one of the person’s', async (t) => {
      const mine = await t.bench.person(t.page('/plain', { whose: 'person' }));
      t.bench.noLongerUntouched(mine);
      const { tab } = await t.run(`await page.goto(${js(t.page('/plain'))}); return 1`);
      const name = tab.replace(/\d+$/, String(mine));
      const row = async () => {
        const r = await t.run(`return JSON.stringify((await tabs()).filter((x) => x.id === ${js(name)}))`);
        return /\[\{.*\}\]/s.exec(r.rest)?.[0] ?? r.text;
      };
      const before = await row();
      const other = await t.agent();
      const using = other.ask({ code: `await page.click('#count'); await sleep(4000); return 'done'`, tab: name });
      await t.site.untilTold(t.k, 'says');
      const during = await row();
      t.is(before.includes(name) && during !== before, 'it looks different while it is in use', { before, during });
      t.has(during, /job/, 'and names the job that has it');
      t.has((await using).rest, /done/, 'the other script ran');
      t.is((await row()) === before, 'afterwards it looks as before', before);
    }),
    check('chrome() takes the same names', async (t) => {
      const r = await t.run(`const a = await open(${js(t.page('/plain', { n: 1 }))});
        const b = await open(${js(t.page('/plain', { n: 2 }))});
        const mine = (await tabs()).filter((x) => x.url.includes(${js(t.k)})).map((x) => x.id);
        // The second as an answer shows it, with the title of its page.
        const g = await chrome('tabs.group', { tabIds: [mine[0], '[' + mine[1] + ' "' + (await b.title()) + '"]'] });
        await sleep(300);
        return 'group ' + g + ' of ' + mine.join()`);
      const group = Number(/group (\d+)/.exec(r.rest)?.[1]);
      const inIt = await t.witness.browser(
        `chrome.tabs.query({ groupId: ${group || -2} }).then((l) => l.map((x) => x.id).join())`,
      );
      t.is(inIt === r.tabs.map(numberOf).join() && r.tabs.length === 2, 'the browser grouped those two', {
        inIt,
        said: r.text,
      });
    }),
    check('closing the browser or its context does nothing, and no other can be started', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/plain'))});
        await page.context().close(); await page.context().browser().close();
        return page.title()`);
      t.has(r.rest, /Plain/, 'the page is still there');
      t.is(t.bench.browser.running, 'the browser runs');
      const other = await t.run(`await page.context().browser().newContext()`);
      t.is(!other.ok, 'a second one is refused', other.text);
    }),
    check('tabs are never brought to the front', async (t) => {
      const before = (await t.witness.tabs()).filter((x) => x.active && t.bench.persons.some((p) => p.id === x.id));
      const result = await t.run(
        `await page.goto(${js(t.page('/plain'))}); await page.bringToFront(); await page.bringToFront(); await page.click('#count')`,
      );
      t.is(result.told.match(/bringToFront/g)?.length === 1, 'one explanation for both calls', result.text);
      const after = await t.witness.tabs();
      for (const b of before)
        t.is(after.find((x) => x.id === b.id)?.active === true, 'the person’s tab is still in front', b);
    }),
  ],
});
