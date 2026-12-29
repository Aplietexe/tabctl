// What an answer could leave out: refusals of what a page sent without wanting an answer, changes in another place
// than the script looked at, lines that only moved, an address that changed alone.
import type { ServerResponse } from 'node:http';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { sleep } from '../support/wait.ts';

const NOTHING = /shows no (other )?change/i;
const UNFINISHED = /may be incomplete|no (answer|reply) yet|still coming/i;

const GET = `const get = (path) => fetch(path + '?k=' + K).then((r) => r.text());`;
const beacon = (id: string, path: string) =>
  `<button id="${id}" onclick="navigator.sendBeacon('${path}?k=' + K, 'draft')">${id}</button>`;
/** Shows in #rows what the server sends, whenever that ends. */
const waits = (path: string) =>
  page(
    'Report',
    `${FILLER}<p id="rows">Loading…</p><script>${GET} get('${path}').then((x) => rows.textContent = x)</script>`,
  );
const LONG_LINE = `${'A'.repeat(3990)} INVOICE-TOTAL-4711 ${'Z'.repeat(400)}`;

/** Something of a text every second. It ends when the browser hangs up. */
const forEver = (type: string) => (_: unknown, res: ServerResponse) => {
  res.writeHead(200, { 'content-type': type });
  const timer = setInterval(() => res.write('data: 1\n\n'), 1000);
  res.write('data: 0\n\n');
  res.on('close', () => clearInterval(timer));
};

/** Reads a page twice: at once, and when nobody waits for it any more. */
async function readTwice(t: Test, path: string): Promise<readonly [string, string]> {
  const first = await t.run(`const p = await open(${js(t.page(path))}); return p.innerText('h1')`);
  await sleep(12_000);
  const later = await t.run(`return page.innerText('h1')`, { tab: first.tab });
  return [first.told, later.told];
}

export const easilyMissed = set('easily-missed', {
  options: { atOnce: 4 },
  pages: {
    '/beacons': page(
      'Beacons',
      `${FILLER}${beacon('refused', '/refuse')}${beacon('kept', '/quick')}${beacon('slow', '/slow')}${beacon('cut', '/cut')}`,
    ),
    '/draft': page(
      'Draft',
      `${FILLER}<input id="draft" aria-label="Draft" onblur="post('/refuse').then((r) => r.text())">`,
    ),
    '/order': page(
      'Order',
      `${FILLER}<p>Total: 42</p><button id="go" onclick="msg.textContent = 'Card refused'; sum.textContent = 'Total: 43'">Pay</button><p role="alert" id="msg"></p><p id="sum"></p>`,
    ),
    '/queue': page(
      'Queue',
      `${FILLER}<button id="turn" onclick="q.prepend(q.lastElementChild)">Turn</button><ol id="q"><li>Refund</li><li>Ship</li><li>Call</li></ol>`,
    ),
    '/steps': page(
      'Steps',
      `${FILLER}<button id="next" onclick="history.pushState({}, '', '/steps/2?k=' + K)">Next</button><a id="part" href="#part-3">Part</a>`,
    ),
    '/twins': page(
      'Twins',
      `${FILLER}<input aria-label="City" value="San Jose"><textarea aria-label="Lines">San\nJose</textarea>`,
    ),
    '/long-line': page('Long line', `<p>${LONG_LINE}</p>`),
    '/loading': waits('/rows'),
    '/cart': page(
      'Cart',
      `${FILLER}<ul id="cart"><li>Desk</li><li>Chair</li><li>Chair</li></ul>
      <button id="sort" onclick="cart.prepend(cart.lastElementChild); say('Order updated')">Sort</button>`,
    ),
    '/trickle': waits('/bits'),
    '/events': page(
      'Events',
      `${FILLER}<script>${GET} new EventSource('/stream?k=' + K); get('/stream').catch(no)</script>`,
    ),
    '/polls': page(
      'Polls',
      `${FILLER}<script>${GET} const poll = () => get('/news').then(poll, () => setTimeout(poll, 500)); poll()</script>`,
    ),
  },
  routes: {
    '/refuse': (_, res) => reply(res, 409, 'The draft has another version'),
    '/quick': (_, res) => reply(res, 204, ''),
    '/slow': async (_, res) => {
      await sleep(8000);
      reply(res, 409, 'Too late');
    },
    '/cut': (_, res) => void res.destroy(),
    '/rows': async (_, res) => {
      await sleep(25_000);
      reply(res, 200, 'Row 1');
    },
    '/news': async (_, res) => {
      await sleep(11_000);
      reply(res, 200, 'none');
    },
    '/bits': forEver('text/plain'),
    '/stream': forEver('text/event-stream'),
  },
  checks: [
    check('a page that sends without wanting an answer: a refusal is told, and nothing else', async (t) => {
      const click = async (id: string) =>
        t.run(`await page.goto(${js(t.page('/beacons'))}); await page.click('#${id}')`);
      const [refused, ...others] = await Promise.all(['refused', 'kept', 'slow', 'cut'].map(click));
      t.has(refused?.told ?? '', /refused[^\n]*\/refuse\b[^\n]*\b409\b[^\n]*another version/, 'the refusal');
      for (const r of others) t.has(r.told, NOTHING, 'nothing to report');
      for (const r of others) t.hasNot(r.told, UNFINISHED, 'and nothing to wait for');
      t.is(t.hits('/slow').length === 1 && t.hits('/cut').length > 0, 'though they were sent');
    }),
    check('leaving a field is an action, by whichever name and also in code for the page', async (t) => {
      const ways = [
        `await page.locator('#draft').blur()`,
        `await page.locator('#draft').evaluate((el) => el.blur())`,
        `await page.locator('#go').focus()`,
      ];
      const leave = async (way: string) => {
        const { tab } = await t.run(`await page.goto(${js(t.page('/draft'))});
          await page.evaluate(() => document.body.append(Object.assign(document.createElement('button'), { id: 'go' })));
          await page.fill('#draft', 'x'); return look(page)`);
        return t.run(way, { tab });
      };
      for (const r of await Promise.all(ways.map(leave)))
        t.has(r.told, /refused[^\n]*\/refuse\b[^\n]*\b409\b/, 'what the server said to it');
    }),
    check('a look for one thing does not hide what else changed, and what it showed is not told twice', async (t) => {
      const visit = `await page.goto(${js(t.page('/order'))});`;
      const click = `await page.click('#go'); return look(page, { find: 'Total' })`;
      const seen = await t.run(`${visit} return look(page)`);
      for (const r of [await t.run(`${visit} ${click}`), await t.run(click, { tab: seen.tab })]) {
        t.has(r.text, /^\+ .*Card refused/m, 'the message');
        t.is(r.text.split('Total: 43').length === 2, 'the new sum once', r.text);
      }
      const next = await t.run(`await page.click('h1')`, { tab: seen.tab });
      t.has(next.told, NOTHING, 'and the next script has nothing left to tell');
    }),
    check('lines that changed places: told, with where they are now', async (t) => {
      const { tab } = await t.run(`await page.goto(${js(t.page('/queue'))}); return look(page)`);
      const r = await t.run(`await page.click('#turn')`, { tab });
      t.has(r.text, /^~ .*Call.*below.*Turn/m, 'which and where');
      t.hasNot(r.told, NOTHING, 'and not that nothing changed');
    }),
    check('the same next to something new, and of a line that is there more than once', async (t) => {
      const { tab } = await t.run(`await page.goto(${js(t.page('/cart'))}); return look(page)`);
      const r = await t.run(`await page.click('#sort')`, { tab });
      t.has(r.text, /^\+ .*Order updated/m, 'what is new');
      t.has(r.text, /^~ .*(Chair|Desk).*now/m, 'and what moved');
    }),
    check('only the address changed: where the tab is now, and that nothing else did', async (t) => {
      const { tab } = await t.run(`await page.goto(${js(t.page('/steps'))}); return look(page)`);
      const next = await t.run(`await page.click('#next')`, { tab });
      t.has(next.told, /\/steps\/2\b.*shows no other change/i, 'a page that calls itself another one');
      const part = await t.run(`await page.click('#part')`, { tab });
      t.has(part.told, /#part-3\b.*shows no other change/i, 'another part of it');
      const none = await t.run(`await page.click('h1')`, { tab });
      t.has(none.told, /shows no change/i, 'and only once');
    }),
    check('two fields with the same words: each has its own', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/twins'))}); return look(page)`);
      t.has(r.rest, /"City" e\d+ = "San Jose"/, 'one in one line');
      t.has(r.rest, /"Lines" e\d+ = "San\\nJose"/, 'one in two');
    }),
    check('find has what stands where a long line would be cut', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/long-line'))}); return look(page, { find: 'INVOICE-TOTAL-4711' })`,
      );
      t.has(r.rest, /A INVOICE-TOTAL-4711 Z/, 'the words');
      t.is(r.rest.length < 1000, 'and not all of the line', r.rest.length);
    }),
    check('read before it was finished: told whatever read it, for each page', async (t) => {
      const visit = (path: string) => `await page.goto(${js(t.page(path))});`;
      const reads = [
        'page.innerText("#rows")',
        'page.evaluate(() => rows.textContent)',
        'page.locator("p").allTextContents()',
        'page.content()',
        'page.screenshot()',
      ];
      const read = async (code: string) => t.run(`${visit('/loading')} const x = await ${code}; return x`);
      for (const r of await Promise.all(reads.map(read))) t.has(r.told, /\/loading\b.*\/rows\b/, r.asked.code ?? '');
      const none = await t.run(`${visit('/loading')} await page.evaluate(() => { document.title = 'mine' })`);
      t.hasNot(none.told, UNFINISHED, 'code that brings nothing back has read nothing');
      const two = await t.run(
        `${visit('/loading')} const a = await look(page); ${visit('/plain')} return [a, await look(page)]`,
      );
      t.has(two.told, /\/loading\b.*may be incomplete/, 'the first page, after the second was read');
      t.hasNot(two.told, /\/plain\b.*may be incomplete/, 'which was finished');
    }),
    check('an answer that comes in pieces is not all there, and one without an end is not waited for', async (t) => {
      const [trickle, events, polls] = await Promise.all(
        ['/trickle', '/events', '/polls'].map((one) => readTwice(t, one)),
      );
      t.has(trickle?.[0] ?? '', /\/trickle\b.*Still coming from GET \/bits\b/, 'more was coming');
      t.hasNot(trickle?.[1] ?? '', UNFINISHED, 'after ten seconds nobody waits for it');
      for (const told of events ?? []) t.hasNot(told, UNFINISHED, 'events never count');
      t.hasNot(polls?.[1] ?? '', UNFINISHED, 'nor what asks again and again');
      t.is(t.hits('/news').length > 1, 'though it does', t.hits('/news').length);
    }),
    check(
      'a script that fails with several pages: the one where it failed, one more, and the names of the others',
      async (t) => {
        const r = await t.run(`const pages = [];
        for (let i = 0; i < 4; i++) pages.push(await open(${js(t.page('/plain'))} + '&n=' + i));
        await pages[0].click('#nowhere', { timeout: 500 })`);
        const shown = Array.from(r.told.matchAll(/^\S+ is at \S+[?&]n=(\d)/gm), ([, n]) => n).join();
        t.is(shown === '0,3', 'the first two', shown);
        const others = /2 more pages[^\n]*/.exec(r.told)?.[0] ?? '';
        const [, second = '?', third = '?'] = r.tabs;
        t.is(others.includes(second) && others.includes(third), 'the others by their names', r.told);
      },
    ),
    check('a look that found nothing is no look at the page: when a script fails the agent gets it', async (t) => {
      const { tab } = await t.run(`await page.goto(${js(t.page('/plain'))}); return look(page, { find: 'NOT THERE' })`);
      const r = await t.run(`await page.click('#nowhere', { timeout: 300 })`, { tab });
      t.is(!r.ok, 'it failed', r.ok);
      t.has(r.text, /This shop sells/, 'the page');
    }),
    check(
      'forward with nowhere to go loads nothing, and a tab that was looked at and closed is not told twice',
      async (t) => {
        const visit = `await page.goto(${js(t.page('/order'))}); await look(page); await page.click('#go');`;
        const [forward, closed] = await Promise.all([
          t.run(`${visit} await page.goForward()`),
          t.run(`${visit} const x = await look(page); await page.close(); return x`),
        ]);
        t.hasNot(forward.told, /loaded/, 'no page was loaded');
        t.has(forward.text, /^\+ .*Card refused/m, 'and what the click changed is told');
        t.is(closed.text.split('Card refused').length === 2, 'once', closed.text);
      },
    ),
    check('what was thrown is no error: said, for then nobody knows the line', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/plain'))});\nthrow 'a text'`);
      t.is(!r.ok, 'it failed', r.ok);
      t.has(r.text, /a text/, 'the words');
      t.has(r.told, /no Error\b.*line/i, 'and why there is no line');
      t.hasNot(r.told, /line \d/, 'and none is made up');
    }),
  ],
});
