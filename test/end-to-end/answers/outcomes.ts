// What became of an action: the server has not answered yet, it refused, the connection broke, nothing changed, the
// page was still loading, or the script failed. A save that was answered must not be called pending, or always saying
// "maybe" would pass.
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { freePort } from '../support/system.ts';
import { sleep, until } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';

const PENDING =
  /no (reply|answer|response)|not (yet )?(answered|replied|come back)|pending|still (waiting|loading)|has not|before the server (had )?answered/i;
const NOTHING = /shows no (other )?change/i;

const button = (id: string, code: string) => `<button id="${id}" onclick="${code}">${id}</button>`;
const BUTTONS = [
  button('slow', `post('/slow').then((r) => say('saved ' + r.status)).catch(no)`),
  button('quick', `post('/quick').then((r) => r.text()).then(() => say('saved'))`),
  button('unread', `post('/quick').then((r) => say('saved ' + r.status))`),
  button('refuse', `post('/refuse').then((r) => r.text()).then(() => say('Not saved'))`),
  button('silent', `post('/refuse').then((r) => r.text())`),
  button('refused-unread', `post('/refuse')`),
  button('later', `setTimeout(() => post('/refuse').then((r) => r.text()), 1500)`),
  button('late', `post('/late').then((r) => r.text()).then(() => say('saved 201'))`),
  button('cut', `post('/cut').catch(no)`),
  button(
    'nobody',
    `fetch('http://127.0.0.1:' + NOBODY + '/order', { method: 'POST', body: 'x', mode: 'no-cors' }).catch(no)`,
  ),
  button(
    'others',
    `fetch(OTHER + '/refuse?k=' + K, { method: 'POST', body: 'x', mode: 'no-cors' }).then((r) => r.text())`,
  ),
  button('reads', `fetch('/refuse?k=' + K).then((r) => r.text())`),
  button('nothing', ''),
];

/** Click one button and give the whole answer. The server answers at once, but on a busy computer that takes a moment. */
const after = async (t: Test, id: string, more = 'await sleep(1500);', nobody = 0) =>
  t.run(`await page.goto(${js(t.page('/orders', { nobody }))}); await look(page); await page.click('#${id}'); ${more}`);

export const outcomes = set('outcomes', {
  pages: {
    '/orders': (hit) => {
      const other = `http://localhost:${hit.host.split(':')[1]}`;
      return page(
        'Orders',
        `${FILLER}<script>const OTHER = '${other}', NOBODY = ${hit.query.get('nobody') ?? 0}</script>${BUTTONS.join('\n')}`,
      );
    },
    '/heartbeat': page(
      'Heartbeat',
      `${FILLER}<script>setInterval(() => post('/refuse').then((r) => r.text()), 300)</script>`,
    ),
    '/loading': page(
      'Report',
      `${FILLER}<p id="rows">Loading…</p><script>fetch('/rows?k=' + K).then((r) => r.text()).then((x) => rows.textContent = x)</script>`,
    ),
    '/receipts': (hit) => {
      const nobody = `http://127.0.0.1:${hit.query.get('nobody') ?? 0}/order`;
      const form = (id: string, action: string) =>
        `<form method="post" action="${action}" target="_blank"><button id="${id}">${id}</button></form>`;
      return page(
        'Receipts',
        `${FILLER}${form('form', '/refuse')}${form('wordless', '/wordless')}${form('fine', '/quick')}
        <a id="link" href="/refuse" target="_blank">link</a><a id="nobody" href="${nobody}" target="_blank">nobody</a>`,
      );
    },
    '/form': page(
      'Form',
      `${FILLER}<form action="/plain"><label>City <input name="city" required></label><button id="send">Send</button></form>`,
    ),
  },
  routes: {
    '/slow': async (_, res) => {
      await sleep(8000);
      reply(res, 200, 'ok');
    },
    '/quick': (_, res) => reply(res, 201, 'ok'),
    '/refuse': (_, res) => reply(res, 403, 'Your session has expired'),
    '/late': async (_, res) => {
      await sleep(2500);
      reply(res, 201, 'ok');
    },
    '/wordless': (_, res) => void res.writeHead(500).end(),
    // The request has arrived and was written down. Only its answer is lost.
    '/cut': (_, res) => void res.destroy(),
    '/rows': async (_, res) => {
      await sleep(25_000);
      reply(res, 200, 'Row 1, Row 2');
    },
  },
  checks: [
    check('a request the server has not answered is said to be pending, also if the tab is closed', async (t) => {
      for (const more of ['', 'await page.close();']) {
        const r = await after(t, 'slow', more);
        const open = t.hits('/slow').at(-1)?.end;
        t.is(open !== 'answered', 'the server had not answered', open);
        t.has(r.told, /\/slow\b/, `it names the request ${more}`);
        t.has(r.told, PENDING, 'as pending');
        t.hasNot(r.text, NOTHING, 'it does not say that nothing changed');
      }
    }),
    check('a click and then another page: it says so, and what is there', async (t) => {
      const [orders, next] = [t.page('/orders'), t.page('/form')];
      const went = await t.run(
        `await page.goto(${js(orders)}); await page.click('#nothing'); await page.goto(${js(next)})`,
      );
      t.has(went.told, /loaded/, 'another page was loaded');
      t.is(went.told.includes('/form'), 'it names the address', went.told);
      t.has(went.rest, /City/, 'and shows the page');
      t.hasNot(went.told, /could not be read|too long/, 'it could be read, so nothing says otherwise');
      const stays = await t.run(
        `await page.click('#send'); await page.goto('http://127.0.0.1:1/').catch(() => {}); return 1`,
        { tab: went.tab },
      );
      t.hasNot(stays.told, /was loaded|could not be read/, 'an address that fails loads nothing');
    }),
    check('an answer that comes after the script ended is seen by the next one', async (t) => {
      const r = await after(t, 'late', '');
      t.has(r.told, /\/late\b/, 'the request is named');
      t.has(r.told, PENDING, 'as pending');
      await until('the page to show the answer', () => t.told('says').some(({ data }) => data === 'saved 201'));
      const next = await t.run('return look(page)', { tab: r.tab });
      t.has(next.text, /saved 201/, 'the page shows what came of it');
      t.hasNot(next.told, PENDING, 'and nothing is pending any more');
    }),
    check('a save that was answered is not called pending', async (t) => {
      const r = await after(t, 'quick');
      t.has(r.text, /saved/, 'the page shows it');
      t.hasNot(r.told, /\/quick\b/, 'there is nothing to report');
    }),
    check('nor one whose answer the page does not read to its end, and a refusal of that kind is told', async (t) => {
      const [saved, refused] = await Promise.all([after(t, 'unread'), after(t, 'refused-unread')]);
      t.has(saved.text, /saved 201/, 'the page shows it');
      t.hasNot(saved.told, /\/quick\b/, 'there is nothing to report');
      t.has(refused.told, /\b403\b/, 'the refusal');
    }),
    check(
      'refused by the server: told with the number and the reason, also if the page shows nothing or is closed',
      async (t) => {
        const cases = [
          after(t, 'refuse'),
          after(t, 'silent'),
          after(t, 'silent', 'await sleep(1500); await page.close();'),
          after(t, 'later', 'await sleep(4000);'),
        ];
        for (const r of await Promise.all(cases)) {
          t.has(r.told, /\/refuse\b/, 'the request');
          t.has(r.told, /\b403\b/, 'the number');
          t.has(r.told, /Your session has expired/, 'the reason');
        }
      },
    ),
    check('what the server said to a form or a link that opened a new tab', async (t) => {
      const visit = `await page.goto(${js(t.page('/receipts', { nobody: await freePort() }))});`;
      const after = async (id: string) => t.run(`${visit} await page.click('#${id}'); await sleep(1000);`);
      const [form, link, wordless, nobody, fine] = await Promise.all(
        ['form', 'link', 'wordless', 'nobody', 'fine'].map(after),
      );
      for (const r of [form, link]) {
        t.has(r?.told ?? '', /refused[^\n]*\/refuse\b/, 'the request');
        t.has(r?.told ?? '', /\b403\b[^\n]*Your session has expired/, 'the number and the reason');
      }
      t.has(wordless?.told ?? '', /refused[^\n]*\/wordless\b[^\n]*\b500\b/, 'also without a word');
      t.has(nobody?.told ?? '', /\/order\b[^\n]*did not reach/, 'one that reached nobody');
      t.hasNot(fine?.told ?? '', /refused|did not reach|\b20\d\b/i, 'and nothing if all went well');
    }),
    check('the connection broke: it may have gone through', async (t) => {
      const r = await after(t, 'cut');
      // Chrome itself may send it a second time.
      t.is(t.hits('/cut').length > 0, 'the server has the request', t.hits('/cut').length);
      t.has(r.told, /\/cut\b/, 'the request');
      t.has(r.told, /may (still )?have|might have|unknown|not known/i, 'it may have gone through');
      const none = await after(t, 'nobody', undefined, await freePort());
      t.has(none.told, /order/, 'one that reached nobody is told too');
      t.hasNot(none.told, /may (still )?have (gone|been|reached)/i, 'and that it did not arrive');
    }),
    check('what the page does by itself, what only reads, and what goes to other sites is not reported', async (t) => {
      const quiet = [
        after(t, 'others'),
        after(t, 'reads'),
        t.run(`await page.goto(${js(t.page('/heartbeat'))}); await sleep(1500); return 'read'`),
      ];
      for (const r of await Promise.all(quiet))
        t.hasNot(r.told, /\b403\b|(refused|broke).*\/refuse\b/i, 'no word of it');
      t.is(t.hits('/refuse').length > 4, 'though the server refused them', t.hits('/refuse').length);
    }),
    check('nothing changed is said only when nothing did', async (t) => {
      const dead = await after(t, 'nothing');
      t.has(dead.told, NOTHING, 'a button that does nothing');
      const alive = await after(t, 'quick');
      t.hasNot(alive.told, NOTHING, 'a button that does something');
    }),
    check('a page that was still loading when it was read: which one, and what for', async (t) => {
      const code = (more: string) =>
        `const p = await open(${js(t.page('/loading'))}); const x = await look(p); ${more} return x`;
      const [kept, closed] = await Promise.all([t.run(code('')), t.run(code('await p.close();'))]);
      for (const r of [kept, closed]) {
        t.has(r.text, /Loading…/, 'it was read while loading');
        t.has(r.told, /\/rows\b/, 'the answer names what was still to come');
        t.has(r.told, /Report|\/loading/, 'and the page');
      }
    }),
    check('a script that fails: the line, the reason, and the page if the agent has not seen it', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/plain'))});
        await page.click('#count');
        await page.click('#is-not-there', { timeout: 700 });
        await page.click('#count')`);
      t.is(!r.ok, 'it is an error', r.ok);
      t.has(r.text, /line 3\b/i, 'the line');
      t.has(r.text, /is-not-there/, 'what it was');
      t.has(r.text, /This shop sells/, 'the page');
      await sleep(500);
      t.is(t.told('says').length === 1, 'nothing after it ran', t.told('says').length);
    }),
    check('what fails while the script does not wait for it: told, with its line', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/plain'))});
        void page.click('#is-not-there', { timeout: 100 });
        await page.waitForFunction(() => performance.now() > 1500);
        return 'done'`);
      t.is(r.ok, 'the script itself is fine', r.text);
      t.has(r.told, /not wait for failed at line 2\b.*is-not-there/, 'told');
    }),
    check('what a running script may not have: at which line and why, once, and not that it never ran', async (t) => {
      const other = await t.agent();
      const theirs = await other.ask({ code: `await page.goto(${js(t.page('/plain'))}); return 1` });
      const holds = other.ask({ code: `await page.waitForFunction(() => window.free)`, tab: theirs.tab });
      const act = `await page.goto(${js(t.page('/plain'))}); await page.click('#count');\n`;
      const CASES: readonly [does: string, why: RegExp][] = [
        [`await tab('missing')`, /missing" is not the name of a tab/g],
        [`await tab(${js(theirs.tab)})`, /is in use/g],
        [`await page.clock.install()`, /clock is shared/g],
        // Where the script goes on, it is the error that says it.
        [`await page.clock.install().catch((e) => log(e.message))`, /clock is shared/g],
        [`void tab('missing'); await sleep(200)`, /missing.{1,4} is not the name of a tab/g],
      ];
      const said = await Promise.all(CASES.map(async ([does]) => (await t.agent()).ask({ code: act + does })));
      for (const [i, [does, why]] of CASES.entries()) {
        const { text = '', told = '' } = said[i] ?? {};
        t.is(text.match(why)?.length === 1, `${does}: the reason, once`, text);
        t.hasNot(told, /did not run|stopped here/, `${does}: it had clicked by then`);
        if (/^await (tab|page)\S*$/.test(does)) t.has(told, /failed at line 2\b/, `${does}: the line`);
      }
      t.is(t.told('says').length === CASES.length, 'each of them had clicked', t.told('says').length);
      await t.witness.page(numberOf(theirs.tab), 'window.free = true');
      t.is((await holds).ok, 'the other script had its tab all the time');
    }),
    check(
      'another extension puts its frame into the page while code runs there: that is what the error says',
      async (t) => {
        // As password managers do. The browser lets go of the tab then, in the middle of everything.
        const r = await t.run(`await page.goto(${js(t.page('/plain'))});
        const runs = page.evaluate(() => new Promise((done) => {
          document.body.appendChild(Object.assign(document.createElement('input'), { type: 'password' })).focus();
          setTimeout(done, 3000);
        }));
        const error = await runs.then(() => 'none', (error) => error.message);
        return [error, 'still at ' + (await page.title())]`);
        t.has(r.rest, /another extension puts a frame/, 'the reason');
        t.hasNot(r.rest, /navigation/, 'and no guess');
        t.has(r.rest, /still at Plain/, 'the script goes on in the same page');
      },
    ),
    check('what the browser itself refuses in a form', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/form'))}); await look(page); await page.click('#send')`);
      t.has(r.told, /fill (out|in) this field|required/i, 'the message of the browser');
      t.has(r.told, /City/, 'and the field');
    }),
  ],
});
