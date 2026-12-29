// Requests of a page, whatever made it send them and in whichever tab: refusals, and answers that are still coming.
// One that the page never reads must not be called still coming for ever.
import { IS_SLOW, SOON_MS } from '../../harness/patience.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { sleep, until } from '../support/wait.ts';

const NOTHING = /shows no (other )?change/i;
const COMING = /still coming/i;
const REFUSED = /refused POST [^\n]*\/refuse\b[^\n]*\b409\b/;

const button = (id: string, code: string) => `<button id="${id}" onclick="${code}">${id}</button>`;
const BUTTONS = [
  button('begins', `post('/begins').then((r) => r.text()).then(say)`),
  button('opens', `window.open('/orders?k=' + K)`),
  button('into', `window.open('', 'receipt'); document.forms.receipt.submit()`),
  // The page does not read the answer, and the browser never tells its end.
  button('unread', `post('/refuse')`),
];

/** Checks whose script has told the server it can answer. */
const released = new Set<string>();

const visit = (t: Test, path: string) => `await page.goto(${js(t.page(path))});`;

export const requests = set('requests', {
  pages: {
    '/shop': page(
      'Shop',
      `${FILLER}${BUTTONS.join('\n')}<form name="receipt" method="post" action="/refuse" target="receipt"></form>`,
    ),
    '/orders': page('Orders', `${FILLER}<script>post('/refuse')</script>`),
    '/soon': page(
      'Report',
      `${FILLER}<p id="rows">Loading…</p>
      <script>fetch('/row?k=' + K).then((r) => r.text()).then((x) => rows.textContent = x)</script>`,
    ),
    '/twice': page(
      'Twice',
      `${FILLER}<p id="worked"></p>${button('begins', `post('/begins')`)}
      ${button('once', `fetch('/events?k=' + K, { headers: { 'x-once': '1' } })`)}
      <script>new Worker('/asks.js?k=' + K).onmessage = () => { worked.textContent = 'done' }; fetch('/events?k=' + K)</script>`,
    ),
    '/worker': page(
      'Worker',
      `${FILLER}${button('order', `post('/refuse').then((r) => r.text())`)}
      <script>navigator.serviceWorker.register('/passes.js', { scope: '/worker' })</script>`,
    ),
    '/compute': ({ query }) => {
      const script = `/plain.js?${query.toString()}`;
      return page(
        'Compute',
        `<p id="result">Waiting</p><script>
          const task = new Worker('${script}');
          task.onmessage = (e) => result.textContent = e.data;
        </script>${query.has('also') ? `<script async src="${script}"></script>` : ''}`,
      );
    },
  },
  routes: {
    '/plain.js': async ({ headers, query, k }, res) => {
      if (query.has('early')) await until('the page to stop the worker', () => released.delete(k), 60_000);
      if (!query.has('hold') && headers['sec-fetch-dest'] === 'worker')
        return reply(res, 200, "postMessage('ready')", 'text/javascript');
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'no-store' });
      res.write('/* still loading */');
    },
    '/submit': () => {},
    '/refuse': (_, res) => reply(res, 409, 'No seats left'),
    '/begins': async ({ headers }, res) => {
      if (headers['x-worker']) return reply(res, 200, 'Order complete');
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('Order ');
      await sleep(3000);
      res.end('complete');
    },
    '/asks.js': ({ k }, res) =>
      reply(
        res,
        200,
        `fetch('/begins?k=${k}', { method: 'POST', body: 'x', headers: { 'x-worker': '1' } }).then((r) => r.text()).then(postMessage)`,
        'text/javascript',
      ),
    '/events': ({ headers }, res) => {
      if (headers['x-once']) return reply(res, 200, 'one');
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('data: hello\n\n');
    },
    '/row': async ({ k }, res) => {
      await until('the script to have read the page', () => released.delete(k), 60_000);
      reply(res, 200, 'Row 1');
    },
    '/read': ({ k }, res) => {
      released.add(k);
      reply(res, 204, '');
    },
    '/passes.js': (_, res) =>
      reply(
        res,
        200,
        `addEventListener('activate', (e) => e.waitUntil(clients.claim()));
        addEventListener('fetch', (e) => e.respondWith(fetch(e.request)));`,
        'text/javascript',
      ),
  },
  checks: [
    check('a worker script finishes and the page settles', async (t) => {
      const r = await t.run(`const p = await open(${js(t.page('/compute'))});
        await p.waitForLoadState('networkidle', { timeout: ${SOON_MS} });
        return 'idle after ' + await p.innerText('#result')`);
      t.has(r.rest, /idle after ready/, 'the worker ran and the network went idle');
      t.hasNot(r.told, /may be incomplete/, 'the script finished');
      t.is(r.ms < SOON_MS, 'open did not wait for the ten second limit', r.ms);
    }),
    check('a worker script finishes while a script at the same address and a submission wait', async (t) => {
      const url = t.otherSite('/compute', { also: 1 });
      const r = await t.run(`await page.goto(${js(url)}, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => result.textContent === 'ready');
        await page.evaluate(() => { void post('/submit') });
        return page.innerText('#result')`);
      t.has(r.rest, /ready/, 'the worker ran');
      const regular = t.hits('/plain.js').find((hit) => hit.headers['sec-fetch-dest'] === 'script');
      t.is(regular?.end === 'open', 'the server is still sending the script');
      t.is(t.hits('/submit')[0]?.end === 'open', 'the server received the submission');
      await t.run('await page.close()', { tab: r.tab });
      t.has(r.told, /may be incomplete.*GET \/plain\.js/, 'the regular script is still loading');
      t.hasNot(r.told, /GET \/plain\.js ×/, 'only one of the two requests is pending');
      t.has(r.told, /No reply yet to POST \/submit/, 'the server has not answered the submission');
    }),
    check('a worker script is stopped before the server sends headers', async (t) => {
      const r = await t.run(`const sent = page.waitForRequest(r => r.url().includes('/plain.js'));
        await page.goto(${js(t.page('/compute', { early: 1 }))});
        await sent;
        await page.evaluate(() => { task.terminate(); void post('/read') });
        await page.waitForLoadState('networkidle', { timeout: ${SOON_MS} });
        return 'idle after ' + await page.innerText('#result')`);
      t.is(t.hits('/plain.js').length === 1, 'the browser requested the worker script');
      t.has(r.rest, /idle after Waiting/, 'the worker never ran');
      t.hasNot(r.told, /may be incomplete/, 'the stopped worker left nothing pending');
    }),
    check('a worker script is still arriving when the page stops the worker', async (t) => {
      const r = await t.run(`const began = page.waitForResponse(r => r.url().includes('/plain.js'));
        await page.goto(${js(t.page('/compute', { hold: 1 }))});
        await began;
        const failed = page.waitForEvent('requestfailed', r => r.url().includes('/plain.js'));
        await page.evaluate(() => task.terminate());
        await failed;
        await page.waitForLoadState('networkidle');
        return 'idle after ' + await page.innerText('#result')`);
      t.has(r.rest, /idle after Waiting/, 'the request ended without finishing the script');
      t.hasNot(r.told, /may be incomplete/, 'nothing is left to arrive');
    }),
    check('an answer that has only begun is still coming, also to what saves', async (t) => {
      const click = `${visit(t, '/shop')} await look(page); await page.click('#begins');`;
      const [begun, over] = await Promise.all([
        t.run(click),
        t.run(`${click} await page.waitForFunction(() => out.textContent === 'Order complete')`),
      ]);
      t.has(begun.told, /answer to POST [^\n]*\/begins\b[^\n]*still coming/, 'more was coming');
      t.hasNot(begun.told, NOTHING, 'and not that nothing changed');
      t.has(over.text, /^\+ .*Order complete/m, 'what came of it');
      t.hasNot(over.told, COMING, 'and then nothing is coming any more');
    }),
    check('whether more of an answer is coming, where something else went to the same address', async (t) => {
      const ready = `${visit(t, '/twice')} await page.waitForFunction(() => worked.textContent === 'done'); await sleep(1200);`;
      const [begins, once] = await Promise.all([
        t.run(`${ready} await page.click('#begins'); await sleep(400);`),
        t.run(`${ready} await page.click('#once'); await sleep(600);`),
      ]);
      t.has(
        begins.told,
        /answer to POST [^\n]*\/begins\b[^\n]*still coming/,
        'the one of a worker is over, this is not',
      );
      t.hasNot(once.told, COMING, 'the events have no end, and this one is over');
    }),
    check('read before it was finished: told until the same is read again', async (t) => {
      const read = `${visit(t, '/soon')} const x = await look(page);
        await page.evaluate(() => void navigator.sendBeacon('/read?k=' + K));
        await page.waitForFunction(() => rows.textContent === 'Row 1');`;
      const other = await t.run(`${read} return [x, await page.title()]`);
      const again = await t.run(`${read} return [x, await look(page)]`);
      t.has(other.told, /\/soon\b.*may be incomplete/, 'the title says nothing about the rest');
      t.hasNot(again.told, /may be incomplete/, 'a second look has it');
    }),
    check('what the page of a new tab sends at once: a refusal is told', async (t) => {
      const r = await t.run(`${visit(t, '/shop')} await page.click('#opens'); await sleep(1500);`);
      t.is(t.hits('/refuse').length === 1, 'it was sent', t.hits('/refuse').length);
      t.has(r.told, REFUSED, 'the refusal');
      t.is(r.told.split(/refused POST/).length === 2, 'once', r.told);
      // Where messages are late its end is not known by then.
      if (!IS_SLOW) t.hasNot(r.told, COMING, 'and that is all of it');
    }),
    check('a form sent into a window that was opened empty: what the server said is told', async (t) => {
      const r = await t.run(`${visit(t, '/shop')} await page.click('#into'); await sleep(1500);`);
      t.has(r.told, /refused[^\n]*\/refuse\b[^\n]*\b409\b[^\n]*No seats left/, 'the number and the reason');
    }),
    check('what code in the page makes it send, by whatever name: a refusal is told, and nothing else', async (t) => {
      const ways = [
        `document.querySelector('#unread').click()`,
        `document.querySelector('#unread').click?.()`,
        `post('/refuse')`,
        `void setTimeout(() => post('/refuse'), 200)`,
      ];
      const run = async (way: string) =>
        t.run(`${visit(t, '/shop')} await page.evaluate(() => { ${way} }); await sleep(600);`);
      const [, ...others] = await Promise.all(ways.map(run)).then((all) => {
        for (const r of all) t.has(r.told, REFUSED, 'the refusal');
        for (const r of all) t.hasNot(r.told, COMING, 'and not that more of it comes');
        return all;
      });
      for (const r of others) t.hasNot(r.told, /change/i, 'nobody knows that this was an action');
      const none = await t.run(`${visit(t, '/shop')} await page.evaluate(() => {});`);
      t.hasNot(none.told, /change|coming|reply/i, 'of code that sends nothing there is nothing to say');
    }),
    check('what a page sends through a worker of its own: a refusal is told', async (t) => {
      const r = await t.run(`${visit(t, '/worker')}
        await page.waitForFunction(() => navigator.serviceWorker.controller);
        await page.click('#order'); await sleep(600);`);
      t.has(r.told, REFUSED, 'the refusal');
    }),
  ],
});
