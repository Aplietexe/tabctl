// Servers and proxies that ask for a name and a password in a window of the browser. A password for them is in no
// answer, error or file, and the server still gets it whole.
import http from 'node:http';
import { PATIENCE_MS, SOON_MS } from '../../harness/patience.ts';
import type { Socket } from 'node:net';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply, type Hit } from '../support/site/server.ts';
import { filesWith } from '../support/system.ts';
import { happens, until } from '../support/wait.ts';

const ASKS = /asks for a name and a password/g;
const count = (text: string, what: RegExp) => [...text.matchAll(what)].length;
const withLogin = (address: string, password: string) => address.replace('://', `://ada:${password}@`);
const passwordOf = ({ headers: { authorization = '' } }: Hit) =>
  Buffer.from(authorization.replace('Basic ', ''), 'base64').toString().replace('ada:', '');
/** What each check wants to hear. */
const right = new Map<string, string>();
/** The cookie that each check gets. */
const sessions = new Map<string, string>();

const FETCH = (path: string) => `fetch('${path}?k=' + K).then((r) => r.status, (e) => e.message)`;

/** Asks for a name and a password itself, and says what it was given. */
async function proxyServer(realm: string) {
  const given: string[] = [];
  const headers = { 'proxy-authenticate': `Basic realm="${realm}"` };
  const server = http.createServer((q, res) => {
    const login = q.headers['proxy-authorization'];
    if (!login) return void res.writeHead(407, headers).end('Who are you?');
    given.push(login);
    reply(res, 200, `<title>Far</title><h1>Through the proxy</h1>${FILLER}`, 'text/html');
  });
  server.on('connect', (_, socket: Socket) => socket.end('HTTP/1.1 502 Not here\r\n\r\n'));
  await new Promise<void>((listening) => server.listen(0, '127.0.0.1', listening));
  const at = server.address();
  const port = typeof at === 'object' && at ? at.port : 0;
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  return { port, given, stop };
}

async function throughProxy(t: Test, realm: string, work: (given: readonly string[]) => Promise<void>): Promise<void> {
  const proxy = await proxyServer(realm);
  const data = `function FindProxyForURL(url, host) { return host === 'far.test' ? 'PROXY 127.0.0.1:${proxy.port}' : 'DIRECT' }`;
  const value = { mode: 'pac_script', pacScript: { data } };
  try {
    await t.run(`await chrome('proxy.settings.set', { value: ${js(value)}, scope: 'regular' })`);
    await work(proxy.given);
  } finally {
    await t.run(`await chrome('proxy.settings.clear', { scope: 'regular' })`);
    proxy.stop();
  }
}

export const httpAuth = set('http-auth', {
  options: { atOnce: 3 },
  pages: {
    '/asks': (hit) =>
      page(
        'Asks',
        `${FILLER}<button id="all">All</button><button id="popup" onclick="window.open('/private?k=' + K)">Open</button><button id="ask" onclick="tell('asking'); fetch('/private?by=' + TOKEN + '&k=' + K).then((r) => tell('status', r.status))">Ask</button><div id="parts"></div>
         <script>
           all.onclick = async () => {
             const source = "fetch('" + location.origin + "/private?k=" + K + "').then((r) => postMessage(r.status), (e) => postMessage(e.message))";
             const worker = new Worker(URL.createObjectURL(new Blob([source])));
             const frame = (address) => new Promise((done) => { const f = document.createElement('iframe'); f.onload = () => done('loaded'); f.src = address; parts.append(f); });
             const other = location.origin.replace('127.0.0.1', 'localhost');
             const got = await Promise.all([
               ${FETCH('/private')},
               new Promise((done) => { const i = new Image(); i.onload = () => done('picture'); i.onerror = () => done('no picture'); i.src = '/private?picture&k=' + K; parts.append(i); }),
               frame('/private?frame&k=' + K), frame(other + '/private?other&k=' + K),
               new Promise((done) => { worker.onmessage = (e) => done(e.data); }),
             ]);
             tell('got', got);
           };
         </script>${hit.query.has('own') ? '<p>Mine</p>' : ''}`,
      ),
  },
  routes: {
    '/extension/ask': (hit, res) => {
      if (hit.headers.authorization) return reply(res, 200, 'Extension answered');
      res.setHeader('www-authenticate', 'Basic realm="Test extension"');
      reply(res, 401, 'No answer');
    },
    '/echo': (hit, res) => {
      const { authorization } = hit.headers;
      if (!authorization) res.setHeader('www-authenticate', `Basic realm="Echo ${hit.k}"`);
      reply(res, authorization ? 200 : 401, `<p>You sent ${authorization ?? 'nothing'}</p>`, 'text/html');
    },
    '/signs-in': (hit, res) => {
      res.setHeader('set-cookie', `session=${sessions.get(hit.k)}`);
      reply(res, 200, 'Signed in');
    },
    '/breaks': (_, res) => void res.destroy(),
    '/private': (hit, res) => {
      if (passwordOf(hit) !== '' && passwordOf(hit) === right.get(hit.k))
        return reply(
          res,
          200,
          `<title>In</title><h1>Welcome in, ${hit.k}</h1>${FILLER}<script>const K = '${hit.k}'</script>`,
          'text/html',
        );
      // A login that the browser remembers counts for the whole realm, and each check needs one of its own.
      res.setHeader('www-authenticate', `Basic realm="Room ${hit.k}"`);
      reply(res, 401, 'Who are you?');
    },
  },
  checks: [
    check(
      'another extension answers the server in a personal tab, but Cancel wins in a script',
      async (t) => {
        const url = t.page('/extension/ask').replace('127.0.0.1', 'auth.localhost');
        // Try the script first, before Chrome can remember the other extension's answer.
        const r = await t.run(`await page.goto(${js(url)}); return page.innerText('body')`);
        const answered = await t.witness.browser('globalThis.answered');
        t.is(r.tab === `here/chrome:${Number(answered)}`, 'the other extension answered in this tab', answered);
        t.has(r.rest, /No answer/, 'the server got no answer and the page did not wait');
        t.has(r.told, /cancel.*another extension/i, 'why the extension could not answer');
        const mine = await t.witness.open(url);
        t.is((await t.witness.page(mine, 'document.body.innerText')) === 'Extension answered', 'it works by hand');
        await t.witness.browser(`chrome.tabs.remove(${mine})`);
      },
      { alone: true },
    ),
    check(
      'a page, a picture, frames, a worker and a new window ask: nothing waits, and the agent is told once',
      async (t) => {
        const r = await t.run(
          `await page.goto(${js(t.page('/asks'))}); await page.click('#all'); await page.waitForFunction(() => parts.children.length === 3);
         const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#popup')]); await popup.waitForLoadState();
         return { popup: await popup.innerText('body'), frame: await page.frameLocator('iframe').first().locator('body').innerText() }`,
        );
        t.is(await t.heard('got'), 'the page got all its answers', r.text);
        t.is(
          js(t.told('got')[0]?.data) === js([401, 'no picture', 'loaded', 'loaded', 401]),
          'as if a person had pressed Cancel',
          t.told('got')[0]?.data,
        );
        t.has(r.rest, /"popup":"Who are you\?","frame":"Who are you\?"/, 'what the server says is there to read');
        // Two servers: the page's own, and that of the frame of another site.
        t.is(count(r.told, ASKS) === 2, 'one line for each server', r.told);
        t.has(r.told, /open\("http:\/\/name:password@127\.0\.0\.1:\d+\/private"\)/, 'how to send them');
      },
    ),
    check('in a tab of the person that no script uses the browser asks as always', async (t) => {
      const mine = await t.witness.open(t.page('/asks', { own: 1 }));
      await t.witness.page(mine, `document.querySelector('#ask').click()`, { click: true });
      await t.site.untilTold(t.k, 'asking');
      // Of two that ask, the later one is the agent's. It has its answer, so the person's could have had one too.
      await t.run(`await page.goto(${js(t.page('/asks'))}); await page.click('#ask')`);
      await t.heard('status');
      const from = t.told('status').map(({ token }) => token);
      const token = await t.witness.page(mine, 'TOKEN');
      t.is(from.length === 1 && from[0] !== token, 'only the agent’s page was told no', { from, token });
      await t.witness.browser(`chrome.tabs.remove(${mine}).then(() => 0)`);
    }),
    check('a name and a password in the address sign in, and are not said or kept anywhere', async (t) => {
      const password = t.vault.fresh('a password in an address');
      right.set(t.k, password);
      const url = t.page('/private');
      const r = await t.run(
        `const p = await open(${js(withLogin(url, password))}); log('at', p.url()); const first = await p.innerText('h1');
         await p.goto(${js(url)}); const then = await p.innerText('h1');
         return { first, then, fetch: await p.evaluate(() => ${FETCH('/private')}), all: (await tabs()).map((tab) => tab.url) }`,
      );
      t.has(r.rest, new RegExp(`"first":"Welcome in, ${t.k}","then":"Welcome in, ${t.k}","fetch":200`), 'inside');
      const failed = await t.run(
        `await page.goto(${js(withLogin(t.page('/private', { left: 1 }), password))}); await page.click('#nothing', { timeout: 300 })`,
      );
      t.is(!failed.ok, 'also when the script fails there', failed.text);
      const list = await t.ask({ job: 'list' });
      const seen = [r, failed, list].map(({ text }) => text).join('\n');
      t.hasNot(seen, /ada:(?!\(hidden)/, 'no answer has them');
    }),
    check('a short password in an address is not kept either', async (t) => {
      right.set(t.k, 'pw1');
      const r = await t.run(
        `await page.goto(${js(withLogin(t.page('/private'), 'pw1'))}); log(page.url()); return page.innerText('h1')`,
      );
      t.has(r.rest, new RegExp(`Welcome in, ${t.k}`), 'inside');
      const packed = Buffer.from('ada:pw1').toString('base64');
      const says = (text: string) => text.includes('ada:pw1') || text.includes(packed);
      t.is(!says(r.text), 'not in the answer', r.text);
      const { folder } = t.bench.product;
      const kept = () => filesWith(folder, says);
      // The list of tabs is written when the tab is let go.
      await until(
        'the tab to be saved',
        () => filesWith(folder, (text) => text.includes(`/private?k=${t.k}`)).length > 0,
      );
      t.is(kept().length === 0, 'nor in a file', kept());
    }),
    check('as the server gets them, however they were sent, and in no error', async (t) => {
      const plain = js(t.page('/echo'));
      const ways: Readonly<Record<string, (url: string, header: string) => string>> = {
        'in an address': (url) => `await page.goto(${url}); return page.innerText('p')`,
        'with no tab': (url) => `return (await context.request.get(${url})).text()`,
        'in a header, with no tab': (_, header) =>
          `return (await context.request.get(${plain}, { headers: { Authorization: ${header} } })).text()`,
        'in a request that goes on': (_, header) =>
          `await page.route('**/echo*', (route) => route.continue({ headers: { authorization: ${header} } })); await page.goto(${plain}); return page.innerText('p')`,
      };
      // Each has its own, or it would be known from the one before.
      for (const [how, code] of Object.entries(ways)) {
        const password = t.vault.fresh(`a password with an encoded name, ${how}`, (r) => `Pw ${r}`);
        const packed = Buffer.from(`alice@uni.edu:${password}`).toString('base64');
        const url = t.page('/echo').replace('://', `://alice%40uni.edu:${encodeURIComponent(password)}@`);
        const r = await t.run(code(js(url), js(`Basic ${packed}`)));
        t.has(r.rest, /You sent Basic \(hidden, \d+ characters\)/, how);
        const files = filesWith(t.bench.product.folder, (text) => text.includes(packed));
        t.is(!r.text.includes(packed) && !files.length, `${how}: neither said nor kept`, { answer: r.text, files });
      }
      const token = t.vault.fresh('a key that a script without a tab sends');
      const sent = await t.run(
        `return (await context.request.get(${plain}, { headers: { Authorization: ${js(`Bearer ${token}`)} } })).text()`,
      );
      t.has(sent.rest, /You sent Bearer \(hidden, 15 characters\)/, 'a key, with no tab');
      const later = await (await t.agent()).ask({ code: `return ['another says', ${js(token)}]` });
      t.has(later.rest, /another says[^]*hidden, 15 characters/, 'nor does another agent, later');
      // The browser has cookies of the person that no script knows.
      sessions.set(t.k, t.vault.fresh('a cookie of the person'));
      await t.run(`await page.goto(${js(t.page('/signs-in'))}); return 'signed in'`);
      const broke = await t.run(`await context.request.get(${js(t.page('/breaks'))}, { headers: { 'x-key': 'any' } })`);
      t.has(broke.text, /apiRequestContext\.get[\s\S]*→ GET/, 'the error says what was asked');
      t.hasNot(broke.text, /cookie:|x-key:/, 'and not what went along');
    }),
    check(
      'a proxy that asks: the agent hears that it is the proxy, and what its page did not get',
      (t) =>
        throughProxy(t, 'The office', async (given) => {
          const r = await t.run(`await page.goto('http://far.test/whole?k=${t.k}', { timeout: ${PATIENCE_MS} })`);
          t.is(!r.ok, 'the page did not come', r.text);
          t.has(r.told, /far\.test\/whole.*the proxy server "127\.0\.0\.1:\d+".*Only the person/, 'why');
          const part = `http://far.test/part?k=${t.k}`;
          const reading = t.run(`await page.goto(${js(t.page('/asks'))});
            await page.evaluate(() => { void fetch(${js(part)}) });
            await page.waitForFunction(() => window.asked); return page.innerText('h1')`);
          const tab = await until('the proxy asks for the part', () => {
            for (const { message } of t.bench.gate.log())
              if ('event' in message && message.is.on === 'asksPassword' && message.is.url === part)
                return message.is.tab;
            return undefined;
          });
          await t.witness.page(tab, 'window.asked = true');
          const s = await reading;
          t.has(s.rest, /Asks/, 'the page still answers');
          t.has(s.told, /far\.test\/part.*the proxy server/, 'also for a part of a page');
          t.hasNot(r.told + s.told, /server of http/, 'the site is not blamed');
          t.is(given.length === 0, 'nobody gave a password', given);
        }),
      { alone: true },
    ),
    check(
      'a proxy whose own extension signs in: it works as without tabctl, and nothing is said',
      (t) =>
        throughProxy(t, 'The VPN', async (given) => {
          const r = await t.run(`await page.goto('http://far.test/?k=${t.k}'); return page.innerText('h1')`);
          t.has(r.rest, /Through the proxy/, 'the page came');
          t.hasNot(r.told, /proxy/, 'nothing about it');
          t.is(given[0] === `Basic ${Buffer.from('vpn:of the person').toString('base64')}`, 'signed in', given);
        }),
      { alone: true },
    ),
    check(
      'after a restart the browser loads a tab before any script does: it does not wait for ever',
      async (t) => {
        const password = t.vault.fresh('a password that the browser forgets while it is closed');
        right.set(t.k, password);
        const url = t.page('/private');
        const left = await t.run(
          `await page.goto(${js(withLogin(url, password))}); await page.goto(${js(url)}); return page.innerText('h1')`,
        );
        t.has(left.rest, /Welcome in/, 'inside');
        await t.bench.browser.end();
        const asked = t.site.hits.length;
        await t.bench.startBrowser();
        const isAsked = (): boolean => t.site.hits.slice(asked).some(({ k, path }) => k === t.k && path === '/private');
        // Some computers are too slow for that, and then Chrome leaves tabs behind for later. So another extension does it.
        if (!(await happens(isAsked, SOON_MS))) {
          const its = (await t.witness.tabs()).find((tab) => tab.url === url);
          await t.witness.browser(`chrome.tabs.reload(${its?.id}).then(() => 1)`);
        }
        await until('the browser to load it', isAsked);
        const agent = await t.agent();
        const code = `return page.innerText('body')`;
        const first = await agent.ask({ code, tab: left.tab });
        const now = [...first.told.matchAll(/here\/chrome:\d+/g)]
          .map(([name]) => name)
          .find((name) => name !== left.tab);
        const then = await agent.ask({ code, tab: now ?? left.tab });
        t.has(then.rest, /Who are you\?/, 'what the server says is there to read');
        t.is(count(`${first.told}\n${then.told}`, ASKS) === 1, 'the agent is told, once', [first.told, then.told]);
      },
      { alone: true, within: 90_000 },
    ),
    check(
      'after a restart of the browser a tab asks again, and the agent is told',
      async (t) => {
        const password = t.vault.fresh('a password that the browser forgets');
        right.set(t.k, password);
        // One stays at the address with the login, the other goes on to the same one without it. On two hosts: what the
        // browser knows, it knows for all tabs.
        const open = (url: string, then: string) =>
          `await page.goto(${js(withLogin(url, password))}); ${then} return page.innerText('h1')`;
        const typed = await t.run(open(t.otherSite('/private'), ''));
        const plain = await t.run(open(t.page('/private'), `await page.goto(${js(t.page('/private'))});`));
        for (const { rest } of [typed, plain]) t.has(rest, /Welcome in/, 'inside');
        await t.bench.browser.end();
        await t.bench.startBrowser();
        const agent = await t.agent();
        const comeBack = async (tab: string) => {
          const code = `return page.innerText('body')`;
          const first = await until('an answer', async () => {
            const said = await agent.ask({ code, tab });
            return /opened again|restart/.test(said.told) && said;
          });
          const now = [...first.told.matchAll(/here\/chrome:\d+/g)].map(([name]) => name).find((name) => name !== tab);
          const then = await agent.ask({ code, tab: now ?? tab });
          return { told: `${first.told}\n${then.told}`, rest: then.rest };
        };
        const before = await comeBack(typed.tab);
        t.has(before.rest, /Welcome in/, 'the browser kept the login with that tab');
        t.has(before.told, new RegExp(`Address when it closed: \\S+/private\\?k=${t.k}$`, 'm'), 'its whole address');
        t.hasNot(before.told, /ada:|redirects/, 'without the login, and it leads nowhere else');
        // The page is loaded when it is needed: for the first of the two answers, or for the second.
        const asked = await comeBack(plain.tab);
        t.has(asked.rest, /Who are you\?/, 'the browser has forgotten what the other one used');
        t.is(count(asked.told, ASKS) === 1, 'the agent is told, once', asked.told);
      },
      { alone: true, within: 90_000 },
    ),
  ],
});
