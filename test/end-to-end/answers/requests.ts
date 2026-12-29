// Requests of a page, whatever made it send them and in whichever tab: refusals, and answers that are still coming.
// One that the page never reads must not be called still coming for ever.
import { IS_SLOW } from '../../harness/patience.ts';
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

/** Checks whose script has read a page that waits for more. */
const wasRead = new Set<string>();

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
  },
  routes: {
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
      await until('the script to have read the page', () => wasRead.delete(k), 60_000);
      reply(res, 200, 'Row 1');
    },
    '/read': ({ k }, res) => {
      wasRead.add(k);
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
