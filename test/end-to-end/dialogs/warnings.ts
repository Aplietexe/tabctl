// What the browser refuses or asks for by itself: pages behind a certificate warning, servers that want a name and a
// password, downloads it holds back.
import { existsSync, readFileSync } from 'node:fs';
import { PATIENCE_MS } from '../../harness/patience.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';

const bad = (t: Test, path: string) => `${t.site.warned}${path}?k=${t.k}`;
const right = `Basic ${Buffer.from('ada:open sesame').toString('base64')}`;

export const warnings = set('warnings', {
  options: { atOnce: 3 },
  pages: {
    '/links': page(
      'Links',
      `${FILLER}<a id="warned">Warned</a><button id="again" onclick="tell('again')">Again</button><button id="fetches" onclick="fetch('/private?k=' + K).then((r) => tell('status', r.status))">Fetch</button>
       <script>const to = new URLSearchParams(location.search).get('to'); if (to) warned.href = to</script>`,
    ),
    '/get': page('Get', `${FILLER}<a id="plain" href="http://plain.test/program">Program</a>`),
  },
  routes: {
    '/private': (hit, res) => {
      if (hit.headers.authorization === right)
        return reply(res, 200, `<title>In</title><h1>Welcome in, ${hit.k}</h1>${FILLER}`, 'text/html');
      res.setHeader('www-authenticate', 'Basic realm="The staff room"');
      reply(res, 401, 'Who are you?');
    },
    '/program': (hit, res) => {
      res.setHeader('content-disposition', 'attachment; filename="setup.exe"');
      reply(res, 200, `MZ program of ${hit.k}`, 'application/octet-stream');
    },
  },
  checks: [
    check('a certificate the browser refuses: why, how to go on, and the tab is where it was', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/links'))}); await page.goto(${js(bad(t, '/plain'))}); return 'arrived'`,
      );
      t.is(!r.ok, 'it is an error', r.text);
      t.has(r.text, /certificate|CERT/, 'why');
      t.has(r.text, /pastWarning/, 'how to go on');
      const tab = await t.witness.tab(r.tab);
      t.has(tab?.url ?? '', /\/links/, 'the tab went back');
      const s = await t.run(`await page.click('#again', { timeout: ${PATIENCE_MS} }); return 'used'`, { tab: r.tab });
      t.is(await t.heard('again'), 'and can be used', s.text);
    }),
    check('the same by a click on a link', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/links', { to: bad(t, '/plain') }))}); await page.click('#warned'); await sleep(2500); return 'clicked'`,
      );
      t.has(r.text, /certificate|CERT/, 'why');
      const s = await t.run(`await page.click('#again', { timeout: ${PATIENCE_MS} }); return 'used'`, { tab: r.tab });
      t.is(await t.heard('again'), 'the tab can be used', s.text);
    }),
    check('with pastWarning the page opens and works, also the next one on that site', async (t) => {
      const r = await t.run(
        `const p = await open(${js(bad(t, '/plain'))}, { pastWarning: true }); await p.click('#count'); return p.innerText('#out')`,
      );
      t.has(r.rest, /1/, 'a click in it');
      t.is(await t.heard('says'), 'arrived', r.text);
    }),
    check('a server that asks for a name and a password: a clear error, and they can be sent along', async (t) => {
      const url = js(t.page('/private'));
      const r = await t.run(`await page.goto(${url}); return page.innerText('body')`);
      t.is(r.ms < 20_000, 'it does not wait for a person', r.ms);
      t.has(r.text, /\b401\b|password|AUTH/i, 'what is the matter');
      const s = await t.run(
        `await page.setExtraHTTPHeaders({ authorization: ${js(right)} }); await page.goto(${url}); return page.innerText('h1')`,
        r.tabs[0] ? { tab: r.tab } : {},
      );
      t.has(s.rest, new RegExp(`Welcome in, ${t.k}`), 'inside');
    }),
    check('a request of a page that is asked for a name: the tab stays usable', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/links'))}); await page.click('#fetches'); await sleep(800); await page.click('#again', { timeout: ${PATIENCE_MS} })`,
      );
      t.is(await t.heard('again'), 'the next click arrives', r.text);
    }),
    check('a download that the browser holds back: why, and how to get it', async (t) => {
      const began = await t.run(
        `await page.goto(${js(`https://shop.test/get?k=${t.k}`)}); const [d] = await Promise.all([page.waitForEvent('download', { timeout: ${PATIENCE_MS} }), page.click('#plain')]); return give(d)`,
      );
      const r = await t.end(began);
      const [file] = r.files;
      const whole = !!file && existsSync(file) && readFileSync(file, 'utf8').startsWith('MZ program');
      // Which files a browser holds back changes from version to version. Either it comes whole, or the agent learns why not.
      t.is(
        whole || /insecure|not secure|without https|blocked|held back|dangerous|refused/i.test(r.text),
        'whole, or a reason',
        r.text,
      );
    }),
  ],
});
