// What an answer says has changed on the page since the agent last saw it: messages first, nothing twice, and as short
// on a page of 10,000 rows as on one of 100.
import { check, js, set } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';

const ROWS = (n: number) =>
  page(
    'Rows',
    `<button id="add" onclick="const p = document.createElement('p'); p.textContent = 'The new row'; rows.prepend(p)">Add</button><button id="alert" onclick="const d = document.createElement('div'); d.role = 'alert'; d.textContent = 'Your card was refused'; document.body.append(d); for (let i = 0; i < 3; i++) add.click()">Alert</button>
     <div id="rows">${Array.from({ length: n }, (_, i) => `<p>Row ${i} with <a href="#${i}">a link</a> and text.</p>`).join('')}</div>`,
  );

export const changes = set('changes', {
  options: { atOnce: 4 },
  pages: {
    '/rows': (hit) => ROWS(Number(hit.query.get('n') ?? 100)),
    '/nearly': page(
      'Nearly',
      `${FILLER}<progress id="bar" aria-label="Upload" value="9999999" max="10000000"></progress><button id="b" onclick="bar.value = bar.max">Send the rest</button>`,
    ),
    '/tabs': page('Tabs', `${FILLER}<button id="b" onclick="out.textContent = 'Changed here'">Change</button>`),
  },
  checks: [
    check('one new row: told, in the same few words on 100 rows and on 10,000', async (t) => {
      const lengths: number[] = [];
      for (const n of [100, 10_000]) {
        const first = await t.run(`await page.goto(${js(t.page('/rows', { n }))}); return (await look(page)).length`);
        const r = await t.run(`await page.click('#add')`, { tab: first.tab });
        t.has(r.text, /The new row/, `${n} rows: the new one is told`);
        lengths.push(r.text.length);
      }
      const [small = 0, large = 0] = lengths;
      t.is(small < 1500 && Math.abs(large - small) < 100, 'the length does not depend on the page', lengths);
    }),
    check('messages come first', async (t) => {
      const first = await t.run(`await page.goto(${js(t.page('/rows'))}); return look(page)`);
      const r = await t.run(`await page.click('#alert')`, { tab: first.tab });
      const [message, row] = [r.text.indexOf('Your card was refused'), r.text.indexOf('The new row')];
      t.is(message >= 0 && row >= 0 && message < row, 'the message before the rows', r.text);
    }),
    check('a script that returned look() gets nothing twice', async (t) => {
      const first = await t.run(`await page.goto(${js(t.page('/rows'))}); return look(page)`);
      const r = await t.run(`await page.click('#add'); return look(page)`, { tab: first.tab });
      t.is(r.text.split('The new row').length === 2, 'once', r.text.slice(0, 1500));
    }),
    check('a slice of look leaves the alert outside it for the final comparison', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/rows'))}); await page.click('#alert');
        return (await look(page)).split('Row 0 with')[0]`);
      t.is(r.text.split('The new row').length === 4, 'three rows, each once', r.text);
      t.has(r.text, /^\+ .*Your card was refused/m, 'the unseen message');
    }),
    check('nothing changed: said so; a click made by code in the page counts too', async (t) => {
      const first = await t.run(`await page.goto(${js(t.page('/plain'))}); return look(page)`);
      const none = await t.run(`await page.click('h1')`, { tab: first.tab });
      t.has(none.told, /shows no change/i, 'nothing changed');
      const inside = await t.run(`await page.evaluate(() => count.click())`, { tab: first.tab });
      t.is(await t.heard('says'), 'it was clicked');
      t.has(inside.text, /^\S* ?\+? ?1$|\+ 1\b/m, 'and what it changed is told');
    }),
    check('a bar that is not full does not look so, and its last bit is told', async (t) => {
      const first = await t.run(`await page.goto(${js(t.page('/nearly'))}); return look(page)`);
      t.has(first.rest, /"Upload".*\b9,?999,?999 of/, 'where it stands');
      const r = await t.run(`await page.click('#b')`, { tab: first.tab });
      t.has(r.text, /"Upload".*\b10000000 of 10000000/, 'and where it stands then');
    }),
    check('two tabs change: told for each by its name', async (t) => {
      const [a, b] = await Promise.all(
        [1, 2].map(() => t.run(`await page.goto(${js(t.page('/tabs'))}); return look(page)`)),
      );
      if (!a || !b) return;
      const r = await t.run(
        `const p = await tab(${js(a.tab)}), q = await tab(${js(b.tab)}); await p.click('#b'); await q.click('#b')`,
      );
      t.is(r.text.split('Changed here').length === 3, 'both', r.text);
      t.is(r.told.includes(a.tab) && r.told.includes(b.tab), 'with their names', r.told);
    }),
    check('an ordinary change stays short however many rows arrive', async (t) => {
      const first = await t.run(`await page.goto(${js(t.page('/rows', { n: 10 }))}); return look(page)`);
      const r = await t.run(
        `await page.evaluate(() => { for (let i = 0; i < 3000; i++) { const p = document.createElement('p'); p.textContent = 'New ' + i; rows.append(p) } }); await page.click('#add')`,
        { tab: first.tab },
      );
      t.is(r.text.length < 1000, 'cut short', r.text.length);
      t.has(r.text, /more|left out|look\(page\)/i, 'and says that it is');
    }),
  ],
});
