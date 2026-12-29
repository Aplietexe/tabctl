// Going on past a full-page warning, about a certificate or a site without https. It counts for that tab, that server
// and that script. No saved login goes there, nor into anything that comes from there, and the person is warned as
// before.
import http from 'node:http';
import { check, js, set, type Test } from '../support/checks.ts';
import { PATIENCE_MS } from '../../harness/patience.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { until } from '../support/wait.ts';

const bad = (t: Test, path: string) => `${t.site.warned}${path}?k=${t.k}`;
/** Without https, and the browser knows no reason to trust it, as it does this computer's own addresses. */
const plainOf = (t: Test) => `http://plain.test:${new URL(t.site.url).port}/plain?k=${t.k}`;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const picture = (from: string) => `<img src="${from}" onload="tell('picture')" onerror="tell('no picture')">`;

/** The vault has a login for each of these. All at once, because tabctl may keep the list for a while. */
const saved: { readonly user: string; readonly password: string }[] = [];
function saveLogins(t: Test): () => boolean {
  if (!saved.length) {
    const hosts = [
      'https://127.0.0.1',
      'https://went-on.localhost',
      'https://long-ago.localhost',
      'https://shop.test',
      'https://plain.test',
      'https://c.github.io',
    ];
    const all = hosts.map((url, at) => {
      const password = t.vault.fresh(`the saved password for ${url}`);
      return { id: `past-${at}`, title: `Past ${at}`, user: `ada-${at}`, password, urls: [url] };
    });
    saved.push(...all);
    t.bench.setLogins(all);
  }
  // Has one of them ever reached a page or a server of this check?
  const got = () =>
    JSON.stringify([
      t.told('field'),
      t.site.hits.filter(({ k }) => k === t.k).map(({ body }) => decodeURIComponent(String(body))),
    ]);
  return () => saved.some(({ password, user }) => [password, user].some((text) => got().includes(text)));
}
const SIGN_IN = `<form method="post" action="/session"><input id="user" name="user" autocomplete="username">
  <input id="pass" name="pass" type="password"><button>Sign in</button></form>
  <button id="popup" onclick="window.open('about:blank').document.body.append(document.forms[0].cloneNode(true))">Window</button>`;

/** The person opens it too. Did the server see them? */
async function personIsWarned(t: Test, address: string, when: string): Promise<void> {
  const word = `person-${when.replaceAll(' ', '-')}`;
  const tab = await t.witness.open(`${address}&who=${word}`);
  const came = t.site.hits.some((hit) => hit.query.get('who') === word);
  const { title } = (await t.witness.tab(tab)) ?? {};
  t.is(!came && !title?.startsWith('Plain'), `the person is warned as ever, ${when}`, { came, title });
  await t.witness.browser(`chrome.tabs.remove(${tab}).then(() => 0)`);
}

export const pastWarnings = set('past-warnings', {
  options: { atOnce: 3 },
  pages: {
    '/state': page('State', `${FILLER}<input id="text" aria-label="Text">`),
    '/shop': (hit) =>
      page(
        'Shop',
        `${FILLER}${picture(`/picture?k=${hit.k}`)}
         <form method="post" action="/order?k=${hit.k}"><input id="what" name="what"><button id="order">Order</button></form>`,
      ),
    '/holds': (hit) => page('Holds', `${FILLER}<iframe src="${hit.query.get('inner') ?? ''}"></iframe>`),
    '/inside': (hit) => page('Inside', `${FILLER}${picture(`/picture?k=${hit.k}&inside`)}`),
    '/links': (hit) =>
      page('Links', `${FILLER}<a id="new" target="_blank" href="${hit.query.get('to') ?? ''}">New</a>`),
    '/signin': page('Sign in', FILLER + SIGN_IN),
    // The page itself comes from a server that nobody warns of.
    '/takes': (hit) => page('Sign in', `${FILLER}${SIGN_IN}<script src="${hit.query.get('from') ?? ''}"></script>`),
    '/session': page('Welcome', FILLER),
    '/thanks': (hit) => page('Thanks', `${FILLER}<p id="cookie">${String(hit.headers.cookie)}</p>`),
  },
  routes: {
    '/order': (hit, res) => {
      res.setHeader('set-cookie', [`order=${hit.k}; HttpOnly; Path=/`, 'second=2; Path=/']);
      res.setHeader('location', `/thanks?k=${hit.k}`);
      reply(res, 302, '');
    },
    '/picture': (_, res) => reply(res, 200, PNG, 'image/png'),
    '/sends-on': ({ k }, res) => {
      res.setHeader('location', `https://c.github.io/signin?k=${k}`);
      reply(res, 302, '');
    },
    '/taken.js': (_, res) => reply(res, 200, `tell('taken')`, 'text/javascript'),
    // It may not even ask whether somebody could pay.
    '/strict': (_, res) => {
      res.setHeader('permissions-policy', 'payment=()');
      reply(res, 200, `<!doctype html><title>Strict</title>${SIGN_IN}`, 'text/html');
    },
    '/data': (hit, res) => reply(res, 200, `${hit.method} ${String(hit.headers['x-mine'])} ${String(hit.body)}`),
  },
  checks: [
    check(
      'a browser-only proxy and name lookup lead to a different server than pastWarning',
      async (t) => {
        const direct: string[] = [];
        const server = http.createServer((req, res) => {
          direct.push(`${req.method} ${req.headers.host}`);
          if (req.method === 'POST' || req.url?.includes('closed')) return res.destroy();
          reply(res, 200, '<h1>Direct</h1>' + FILLER, 'text/html');
        });
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
        const address = server.address();
        if (!address || typeof address === 'string') throw Error('No port for the direct server');
        // The browser maps *.plain.test to the test site. Only the program uses the port in the address.
        const data = `function FindProxyForURL(url, host) { return host === 'proxy.test' ? 'PROXY ${new URL(t.site.url).host}' : 'DIRECT' }`;
        const value = { mode: 'pac_script', pacScript: { data } };
        try {
          await t.run(`await chrome('proxy.settings.set', {value:${js(value)}, scope:'regular'})`);
          for (const name of ['proxy.test', 'route.plain.test']) {
            const host = `${name}:${address.port}`;
            const url = `http://${host}/plain?k=${t.k}`;
            const normal = await t.run(`await page.goto(${js(url)}); return page.innerText('h1')`);
            t.has(normal.rest, /Plain/, 'Chrome got the test site');
            t.hasNot(normal.told, /pastWarning/, 'no warning on a normal visit');
            const r = await t.run(`const p = await open(${js(url)}, {pastWarning:true});
            await p.evaluate(() => fetch('/save', {method:'POST'}).catch(() => {})); return p.innerText('h1')`);
            t.has(r.rest, /Direct/, 'the direct server answered instead');
            t.is(direct.includes(`POST ${host}`), 'the direct server saw the write', direct);
            t.has(r.told, /POST \/save.*may have gone through/, 'the write may have arrived');
            t.has(r.told, /pastWarning.*direct.*proxy.*DNS.*different/i, 'the result is for the direct route');
            const failed = await t.run(`await open(${js(url + '&closed')}, {pastWarning:true})`);
            t.is(!failed.ok, 'the direct server did not reply', failed.text);
            t.has(failed.told, /pastWarning.*direct.*proxy.*DNS.*different/i, 'also when the direct request fails');
          }
        } finally {
          server.close();
          server.closeAllConnections();
          await t.run(`await chrome('proxy.settings.clear', {scope:'regular'})`);
        }
      },
      { alone: true },
    ),
    check('a form, its redirect, cookies and pictures get through', async (t) => {
      const r = await t.run(
        `const p = await open(${js(bad(t, '/shop'))}, { pastWarning: true }); await p.fill('#what', 'three apples & a pear');
         await Promise.all([p.waitForURL('**/thanks*'), p.click('#order')]); return p.innerText('#cookie')`,
      );
      t.has(r.rest, new RegExp(`order=${t.k}; second=2`), 'the cookies of the redirect are sent to the next page');
      const [order] = t.hits('/order');
      const seen = { body: String(order?.body), type: order?.headers['content-type'], from: order?.headers.origin };
      t.is(
        seen.body === 'what=three+apples+%26+a+pear' &&
          seen.type === 'application/x-www-form-urlencoded' &&
          seen.from === t.site.warned,
        'the form arrives as the page sent it',
        seen,
      );
      t.is(t.hits('/order').length === 1, 'and once', t.hits('/order').length);
      t.is(await t.heard('picture'), 'the picture', t.told('no picture'));
    }),
    check('a saved login never goes there, nor into a window or a page that comes after it', async (t) => {
      const [there, other] = [bad(t, '/signin'), `https://shop.test/signin?k=${t.k}`];
      const isOut = saveLogins(t);
      const go = `const p = await open(${js(there)}, { pastWarning: true });`;
      const [first, popup, later] = await Promise.all([
        t.run(`${go} await login(p)`),
        t.run(
          `${go} const [w] = await Promise.all([p.waitForEvent('popup'), p.click('#popup')]); await w.waitForSelector('#pass'); await login(w)`,
        ),
        t.run(`${go} await p.goto(${js(other)}); await login(p)`),
      ]);
      for (const [what, r] of Object.entries({ first, popup, later })) {
        t.has(r.told, /Nothing was filled in[\s\S]*warns of it[\s\S]*new tab/, `${what}: why, and what to do`);
        t.is(!r.ok, `${what}: it is an error`, r.text);
      }
      t.is(!isOut(), 'no page and no server got anything', t.told('field'));
      const r = await t.run(`const p = await open(${js(other)}); await login(p)`);
      t.is(r.ok && isOut(), 'in a new tab the site that has no warning gets its own', r.text);
    }),
    check(
      'nor when the program was started again meanwhile',
      async (t) => {
        const there = bad(t, '/signin');
        const isOut = saveLogins(t);
        const { tab } = await t.run(`await open(${js(there)}, { pastWarning: true })`);
        t.bench.product.killProgram();
        await t.bench.product.ready();
        const r = await until('the next script to run', async () => {
          const said = await t.run(`await login(page)`, { tab });
          return /filled in/.test(said.text) && said;
        });
        t.has(r.told, /Nothing was filled in[\s\S]*warns of it/, 'the next script in that tab hears the same');
        t.is(!isOut(), 'and nothing got out', t.told('field'));
      },
      { alone: true },
    ),
    check('nor where the person themselves went on past the warning', async (t) => {
      // The browser remembers that for the server's name, and the other checks need theirs refused.
      const there = `${t.site.warned.replace('127.0.0.1', 'went-on.localhost')}/signin?k=${t.k}`;
      const isOut = saveLogins(t);
      const mine = await t.witness.open(there);
      await t.witness.page(mine, 'certificateErrorPageController.proceed()');
      await until('the page behind the warning', async () => (await t.witness.tab(mine))?.title.startsWith('Sign in'));
      const r = await t.run(
        `await page.goto(${js(there)}); const title = await page.title(); log(title); await login(page)`,
      );
      t.has(r.text, /Sign in/, 'the script gets there too, as the person would');
      t.has(r.told, /Nothing was filled in[\s\S]*warns of it/, 'but nothing is filled in');
      t.is(!isOut(), 'and nothing got out', t.told('field'));
      await t.witness.browser(`chrome.tabs.remove(${mine}).then(() => 0)`);
    }),
    check('nor into a page that takes a script from such a server, or that it sends the tab to', async (t) => {
      // The browser remembers that for the whole site, and the other checks need theirs as it was.
      const server = t.site.warned.replace('127.0.0.1', 'only-a-script.localhost');
      const takes = `https://c.github.io/takes?k=${t.k}&from=${encodeURIComponent(`${server}/taken.js?k=${t.k}`)}`;
      const isOut = saveLogins(t);
      const mine = await t.witness.open(`${server}/plain?k=${t.k}`);
      await t.witness.page(mine, 'certificateErrorPageController.proceed()');
      await until('the page behind the warning', async () => (await t.witness.tab(mine))?.title.startsWith('Plain'));
      const before = await t.witness.open(takes);
      t.is(await t.heard('taken'), 'the script runs in the page');
      const [r, there, sentOn] = await Promise.all([
        t.run(`await page.goto(${js(takes)}); await login(page)`),
        t.run(`await login(page)`, { tab: `here/chrome:${before}` }),
        t.run(`await page.goto(${js(`${server}/sends-on?k=${t.k}`)}); log(page.url()); await login(page)`),
      ]);
      t.has(r.told, /Nothing was filled in/, 'nothing is filled in');
      t.has(sentOn.rest, /c\.github\.io\/signin/, 'the other tab is on a page that nobody warns of');
      t.has(sentOn.told, /Nothing was filled in/, 'nor there');
      t.has(there.told, /Nothing was filled in/, 'nor in one that was there before');
      t.is(!isOut(), 'and nothing got out', t.told('field'));
      for (const tab of [mine, before]) await t.witness.browser(`chrome.tabs.remove(${tab}).then(() => 0)`);
    }),
    check('nor where they went on before any script was there, nor into a window that it opens', async (t) => {
      const there = `${t.site.warned.replace('127.0.0.1', 'long-ago.localhost')}/signin?k=${t.k}`;
      const isOut = saveLogins(t);
      const mine = await t.witness.open(there);
      await t.witness.page(mine, 'certificateErrorPageController.proceed()');
      await until('the page behind the warning', async () => (await t.witness.tab(mine))?.title.startsWith('Sign in'));
      const before = `const all = (await tabs()).filter((x) => x.url.includes(${js(t.k)}));`;
      const names = await t.run(`${before} return all.map((x) => x.id)`);
      const [tab = ''] = JSON.parse(names.rest.trim()) as string[];
      const first = await t.run(`await login(page)`, { tab });
      t.has(first.told, /Nothing was filled in[\s\S]*page\.reload\(\)/, 'nobody knows how it came, and what to do');
      const popup = await t.run(
        `const [w] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => void open(location.href))]);
         await w.waitForSelector('#pass'); await login(w)`,
        { tab },
      );
      t.has(popup.told, /Nothing was filled in/, 'nor in a window of the same site');
      const again = await t.run(`await page.reload(); await login(page)`, { tab });
      t.has(again.told, /Nothing was filled in[\s\S]*warns of it/, 'then it is known');
      t.is(!isOut(), 'and nothing got out', t.told('field'));
      await t.witness.browser(`chrome.tabs.remove(${mine}).then(() => 0)`);
    }),
    check('a page of the person that came without a warning gets its login as it stands there', async (t) => {
      for (const [path, isStrict] of [
        ['/signin', false],
        ['/strict', true],
      ] as const) {
        const isOut = saveLogins(t);
        const mine = await t.witness.open(`https://shop.test${path}?k=${t.k}`);
        await t.witness.page(
          mine,
          `globalThis.heard = []; new ReportingObserver((all) => heard.push(...all.map(({ body }) => body.message))).observe(); 1`,
        );
        const named = await t.run(`return (await tabs()).find((x) => x.url.includes(${js(`${path}?k=${t.k}`)})).id`);
        const tab = named.rest.trim();
        const r = await t.run(`await login(page)`, { tab });
        if (isStrict) {
          t.has(r.told, /Nothing was filled in[\s\S]*page\.reload\(\)/, 'the browser cannot say it: what to do');
          t.is((await t.witness.page(mine, 'heard.length')) === 0, 'and the page hears of nothing');
          const again = await t.run(`await page.reload(); await login(page)`, { tab });
          t.is(again.ok, 'then it is signed in', again.text);
        } else t.is(r.ok && isOut(), 'it is signed in', r.text);
        t.is(t.hits(path).length === (isStrict ? 2 : 1), 'nothing was loaded by itself', t.hits(path).length);
        await t.witness.browser(`chrome.tabs.remove(${mine}).then(() => 0)`);
      }
    }),
    check('that server in a frame of another site: the frame and what it needs come too', async (t) => {
      const holds = `https://shop.test/holds?k=${t.k}&inner=${encodeURIComponent(bad(t, '/inside'))}`;
      const r = await t.run(
        `const p = await open(${js(bad(t, '/plain'))}, { pastWarning: true }); await p.goto(${js(holds)}); return p.frameLocator('iframe').locator('h1').innerText()`,
      );
      t.has(r.rest, /Inside/, 'the frame');
      t.is(await t.heard('picture'), 'and its picture', t.told('no picture'));
    }),
    check('a link that opens a new tab on such a server: why, how to go on, and no tab is stuck', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/links', { to: bad(t, '/plain') }))}); await page.click('#new'); return 'clicked'`,
      );
      const why = /certificate.*pastWarning/;
      // The answer waits only a moment for a page that the script did not wait for. Then the next one there says why.
      const late = !why.test(r.told) && /new tab: (\S+)\. It does not show \S+ so far/.exec(r.told)?.[1];
      const next = `await page.waitForURL(/plain/, { timeout: ${PATIENCE_MS} })`;
      const told = late ? await t.run(next, { tab: late }) : r;
      t.has(told.told, why, 'why, and how to go on');
    }),
    check('it counts for that tab and that server, and ends with the script', async (t) => {
      const plain = bad(t, '/plain');
      const running = t.run(
        `const p = await open(${js(plain)}, { pastWarning: true }); await p.evaluate(() => tell('open'));
         await p.waitForFunction(() => window.goOn, null, { timeout: ${PATIENCE_MS} }); await p.reload(); const again = await p.innerText('h1');
         const other = await p.goto(${js(plain.replace('127.0.0.1', 'localhost'))}).then(() => 'let in', (e) => 'refused');
         return { again, other }`,
      );
      await t.site.untilTold(t.k, 'open');
      await personIsWarned(t, plain, 'while the script runs');
      const tab = (await t.witness.tabs()).find(({ url }) => url === plain);
      await t.witness.page(tab?.id ?? 0, 'window.goOn = true');
      const r = await running;
      t.has(r.rest, /"again":"Plain/, 'the page can be loaded again');
      t.has(r.rest, /"other":"refused"/, 'another server is not let in');
      await personIsWarned(t, plain, 'after the script');
      const next = await t.run(`await page.goto(${js(plain)}); return 'let in'`, { tab: r.tab });
      t.hasNot(next.rest, /let in/, 'nor is the next script in that tab');
      t.has(next.told, /certificate/, 'it hears why');
    }),
    check('requests that the script wants to see or change are still its own', async (t) => {
      const r = await t.run(
        `const p = await open(${js(bad(t, '/plain'))}, { pastWarning: true });
         await p.route('**/mine*', (route) => route.fulfill({ body: 'from the script' }));
         await p.route('**/data*', (route) => route.continue({ headers: { ...route.request().headers(), 'x-mine': 'yes' } }));
         const get = (path, more) => p.evaluate(([path, more]) => fetch(path + '?k=' + K, more).then((r) => r.text()), [path, more]);
         return [await get('/mine'), await get('/data', { method: 'PUT', body: 'as the page sent it' })]`,
      );
      t.has(r.rest, /from the script/, 'answered by the script');
      t.has(r.rest, /PUT yes as the page sent it/, 'changed by the script');
    }),
    check('a call that waited when the warning came ends with the reason', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/state'))}); await page.fill('#text', 'typed before');
         const waits = page.locator('#never').waitFor({ timeout: 40_000 }).then(() => 'came', (e) => e.message);
         await page.goto(${js(bad(t, '/plain'))}).catch(() => {});
         return { waited: await waits, typed: await page.inputValue('#text'), at: page.url() }`,
      );
      t.is(r.ms < 20_000, 'at once', r.ms);
      t.has(r.rest, /"waited":"[^"]*(certificate|CERT|warning)/, 'why');
      t.has(r.rest, /"typed":"typed before"/, 'a script that catches the error goes on where it was');
      t.has(r.told, /pastWarning/, 'and the agent is told all the same');
    }),
  ],
});

export const withoutHttps = set('without-https', {
  options: { atOnce: 2, preferences: { https_only_mode_enabled: true } },
  pages: { '/signin': page('Sign in', FILLER + SIGN_IN), '/session': page('Welcome', FILLER) },
  checks: [
    check('a site without https: why, how to go on, and the tab is where it was', async (t) => {
      const [before, plain] = [t.otherSite('/person'), plainOf(t)];
      const r = await t.run(`await page.goto(${js(before)}); await page.goto(${js(plain)}); return 'arrived'`);
      t.is(!r.ok, 'it is an error', r.text);
      t.has(r.told, /no https/, 'why');
      t.has(r.told, /pastWarning/, 'how to go on');
      t.is((await t.witness.tab(r.tab))?.url === before, 'the tab went back', await t.witness.tab(r.tab));
      const s = await t.run(`await page.fill('#mine', 'used'); return page.inputValue('#mine')`, { tab: r.tab });
      t.has(s.rest, /used/, 'and can be used');
    }),
    check('a saved login never goes to a site without https, though its address there begins with https', async (t) => {
      const plain = plainOf(t).replace('/plain?', '/signin?');
      const isOut = saveLogins(t);
      const r = await t.run(`const p = await open(${js(plain)}, { pastWarning: true }); await login(p)`);
      t.has(r.told, /Nothing was filled in/, 'it says so');
      t.is(!isOut(), 'and nothing got out', t.told('field'));
    }),
    check('with pastWarning it opens and works, and the person is still warned', async (t) => {
      const plain = plainOf(t);
      const r = await t.run(
        `const p = await open(${js(plain)}, { pastWarning: true }); await p.click('#count'); return p.innerText('#out')`,
      );
      t.has(r.rest, /1/, 'a click in it');
      t.is(await t.heard('says'), 'arrived', r.text);
      await personIsWarned(t, plain, 'after the script');
    }),
    check('typing the address again is not needed: the same tab goes on with what was there', async (t) => {
      const plain = plainOf(t);
      const r = await t.run(
        `await page.goto(${js(t.otherSite('/person'))}); await page.fill('#mine', 'typed before'); await page.goto(${js(plain)}).catch(() => {}); return page.inputValue('#mine')`,
      );
      t.has(r.rest, /typed before/, 'what was typed is there');
      await until('the tab to be back', async () => (await t.witness.tab(r.tab))?.url.includes('/person'));
    }),
  ],
});
