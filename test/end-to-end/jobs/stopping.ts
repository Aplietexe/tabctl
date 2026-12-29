// `stop` at random moments of everything a script can be doing. The page is watched for seconds after it, for one more
// click that was on its way.
import type { ServerResponse } from 'node:http';
import type { Said } from '../support/agent.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { sleep, until } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';

const WORKS: Record<string, string> = {
  'loading pages': `for (;;) await page.goto(URL + '&again=' + Math.random())`,
  clicking: `for (;;) await page.click('#go')`,
  typing: `for (;;) await page.locator('#text').pressSequentially('hello world ')`,
  reading: `for (;;) { await look(page); await page.screenshot() }`,
  'blocking requests': `await page.route('**/data*', (r) => r.abort()); for (;;) { await page.click('#go'); await sleep(50) }`,
  'holding a request': `await page.route('**/data*', () => {}); await page.click('#go'); await sleep(1e6)`,
  'being offline': `await context.setOffline(true); for (;;) await page.hover('#go')`,
  'running code in the page': `await page.evaluate(() => new Promise(() => {}))`,
  'waiting for a question': `page.on('dialog', () => {}); await page.click('#ask')`,
  downloading: `for (;;) { const [d] = await Promise.all([page.waitForEvent('download'), page.click('#save')]); await give(d) }`,
  'opening tabs': `for (;;) { const p = await open(URL + '&extra=1'); await p.close() }`,
  'changing the page': `await page.setViewportSize({ width: 390, height: 800 }); await page.emulateMedia({ media: 'print' }); for (;;) await page.mouse.move(Math.random() * 300, 200)`,
  // It needs nothing of the browser, which would refuse it.
  'asking its server by itself': `for (;;) { await fetch(URL.replace('/busy', '/data')); await sleep(50) }`,
  // It goes on whatever happens to it.
  'refusing to stop': `for (;;) try { await page.click('#go') } catch { await sleep(1) }`,
};

/** What a script can leave under way when it ends, and what its answer has to say of it. */
const LEAVES: readonly { readonly code: string; readonly says?: RegExp; readonly how?: 'fails' }[] = [
  {
    code: `void page.click('#late')`,
    says: /ended while page\.click was still under way at line 2:.*Nothing was clicked or typed.*`await`/,
  },
  // With a signal of its own.
  {
    code: `void page.click('#late', { signal: AbortSignal.timeout(20_000) })`,
    says: /ended while page\.click was still under way at line 2:.*Nothing was clicked or typed.*`await`/,
  },
  {
    code: `await Promise.all([page.click('#late'), page.locator('#absent').waitFor({ timeout: 250 })])`,
    says: /failed while page\.click was still under way at line 2:.*Nothing was clicked or typed/,
    how: 'fails',
  },
  {
    code: `void page.locator('#text').pressSequentially('hello', { delay: 500 }); await page.waitForFunction(() => document.querySelector('#text').value)`,
    says: /while locator\.pressSequentially was .* can have happened or not/,
  },
  {
    code: `void page.locator('#late').evaluate((b) => b.click())`,
    says: /while locator\.evaluate was .* called off if it had not begun/,
  },
  {
    code: `void page.evaluate(() => new Promise((done) => setTimeout(done, 60_000)))`,
    says: /while page\.evaluate was .* called off if it had not begun/,
  },
  { code: `void page.goto(HELD)`, says: /while page\.goto was .* can have happened or not/ },
  { code: `void open(HELD)`, says: /while open was .* can have happened or not/ },
  // Of what only waits or reads nothing is said.
  { code: `void page.waitForEvent('popup'); void page.waitForSelector('#late'); void page.innerText('#late')` },
];

const setUp = (t: Test, n: number) => `const URL = ${js(t.page('/busy', { n }))}; await page.goto(URL); `;

/** Starts one script and learns its name from the list. One after the other: the list does not say whose a job is. */
async function begin(t: Test, code: string, tab?: string): Promise<{ job: string; answer: Promise<Said | string> }> {
  const before = new Set((await t.ask({ job: 'list' })).listedJobs);
  const agent = await t.agent();
  const answer = agent.tryTo({ code, ...(tab && { tab }) });
  const job = await until(
    'the job',
    async () => (await t.ask({ job: 'list' })).listedJobs.find((j) => !before.has(j)),
    10_000,
    20,
  );
  return { job, answer };
}

/** Requests that no answer was given to yet, by check. */
const held = new Map<string, ServerResponse[]>();

export const stopping = set('stopping', {
  // Fifteen scripts that never rest. Beside another set they take longer for a word than Playwright waits.
  options: { atOnce: 1, quiet: true },
  pages: {
    '/busy': page(
      'Busy',
      `${FILLER}<button id="go" onclick="fetch('/data?k=' + K).then((r) => r.text()).then(say, no)">Go</button><input id="text" aria-label="Text">
       <button id="ask" onclick="say(confirm('Really?'))">Ask</button>
       <button id="save" onclick="const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['x'])); a.download = 'x.txt'; a.click()">Save</button>
       <button id="check" onclick="tell('check')">Check</button>`,
    ),
    '/later': page(
      'Later',
      `${FILLER}<input id="text" aria-label="Text"><script>
      const ping = () => fetch('/check').then((r) => r.text());
      const arrive = () => document.body.append(Object.assign(document.createElement('button'), { id: 'late', textContent: 'Order', onclick: () => tell('ordered') }))</script>`,
    ),
  },
  routes: {
    '/data': (_, res) => reply(res, 200, 'data'),
    '/check': (_, res) => reply(res, 200, 'reached'),
    '/held': (hit, res) => void held.set(hit.k, [...(held.get(hit.k) ?? []), res]),
  },
  checks: [
    check(
      'at any moment of any work: it ends, and from then on its page is left alone',
      async (t) => {
        const other = await t.agent();
        const bystander = other.ask({
          code: `for (let i = 0; i < 40; i++) { log('alive', i); await sleep(500) } return 'the bystander ended'`,
        });
        await Promise.all(
          Object.entries(WORKS).map(async ([what, work], n) => {
            // The tab exists before, so that it can be tried afterwards.
            const { tab } = await t.run(`${setUp(t, n)} return 'ready'`);
            return { what, work, n, tab };
          }),
        ).then(async (list) => {
          const begun = [];
          for (const x of list) begun.push({ ...x, ...(await begin(t, setUp(t, x.n) + x.work, x.tab)) });
          await Promise.all(
            begun.map(async ({ what, n, tab, job, answer }) => {
              // Its page was opened once before, and is loaded again as the first thing the script does.
              const loaded = () => t.hits('/busy').filter((h) => h.query.get('n') === String(n)).length > 1;
              await until(`${what} to begin`, loaded);
              await sleep(200 + Math.random() * 2000);
              const stopped = await other.ask({ stop: job });
              t.is(stopped.ms < 10_000, `${what}: stopped quickly`, stopped.ms);
              const said = await answer;
              t.has(typeof said === 'string' ? said : said.text, /stop/i, `${what}: its own agent is told`);
              const from = Date.now() + 300;
              await sleep(3000);
              const mine = (h: { headers: { referer?: string | undefined }; query: URLSearchParams }) =>
                `${h.query.get('n') ?? ''}|${h.headers.referer ?? ''}`.match(
                  new RegExp(`(^${n}\\||[?&]n=${n}(&|$))`),
                ) !== null;
              const later = t.site.hits.filter((h) => h.k === t.k && h.at > from && mine(h));
              t.is(
                later.length === 0,
                `${what}: nothing arrives any more`,
                later.map((h) => `${h.path} ${h.at - from} ms later`),
              );
              // Stopped in the very moment in which a page comes, that can stay half there, as when a person presses Stop.
              const again =
                what === 'loading pages' ? `if (!(await page.locator('#check').count())) await page.reload();` : '';
              const r = await other.ask({
                code: `${again} await page.click('#check'); await sleep(800); return 'usable'`,
                tab,
              });
              t.has(r.rest, /usable/, `${what}: the tab can be used`);
            }),
          );
          // Which of them could reach their server again, each by its own page.
          for (const { what, tab } of begun) {
            const r = await other.ask({
              code: `return page.evaluate(() => fetch('/check?k=' + K).then((r) => r.text(), () => 'failed'))`,
              tab,
            });
            t.has(r.rest, /reached/, `${what}: nothing is blocked, and it is online`);
          }
        });
        const by = await bystander;
        t.has(by.text, /the bystander ended/, 'a script nobody stopped goes on to its end');
      },
      { within: 120_000 },
    ),
    check('what a script leaves under way when it ends is called off and told, and its listeners stay', async (t) => {
      const ended = await Promise.all(
        LEAVES.map(async ({ code, says, how }) => {
          const agent = await t.agent();
          const start = `await page.goto(${js(t.page('/later'))}); store.heard = 0; page.on('response', () => store.heard++); const HELD = ${js(t.page('/held'))};`;
          const r = await agent.ask({ code: `${start}\n${code};\nawait sleep(300); return 'end'` });
          t.is(r.ok === (how !== 'fails'), `${code}: how it ended`, r.text);
          if (says) t.has(r.told, says, `${code}: told`);
          else t.hasNot(r.told, /still under way|not wait for/, `${code}: not told`);
          t.is(r.text.match(/has ended\./g) === null, `${code}: and that once`, r.text);
          return { code, agent, tab: r.tab, own: numberOf(r.tab) };
        }),
      );
      const typed = await Promise.all(
        ended.map(({ own }) => t.witness.page(own, 'document.querySelector("#text").value')),
      );
      await Promise.all(ended.map(({ own }) => t.witness.page(own, 'arrive()')));
      for (const res of held.get(t.k) ?? []) if (!res.destroyed) reply(res, 200, '<title>Held</title>', 'text/html');
      await sleep(2000);
      t.is(!t.told('ordered').length, 'nothing was clicked after the answer', t.told('ordered'));
      t.is(t.site.loads.filter((one) => one.k === t.k).length === LEAVES.length, 'and no page came', t.site.loads);
      const titles = (await t.witness.tabs()).map(({ title }) => title);
      t.is(!titles.some((title) => /^(Held|about:blank)$/.test(title ?? '')), 'nor a tab', titles);
      await Promise.all(
        ended.map(async ({ code, agent, tab, own }, i) => {
          const now = await t.witness.page(own, 'document.querySelector("#text").value');
          t.is(now === typed[i], `${code}: nothing more was typed`, [typed[i], now]);
          const r = await agent.ask({
            code: `await page.evaluate(() => ping()); await sleep(200); return 'heard ' + store.heard`,
            tab,
          });
          t.has(r.rest, /heard [1-9]/, `${code}: its listener goes on`);
        }),
      );
    }),
    check('stopping one that has ended, or was never there, says so', async (t) => {
      const { job, answer } = await begin(t, `return 'ended by itself'`);
      await answer;
      const r = await t.ask({ stop: job });
      t.has(r.text, /end|finish|done|not running|no longer|already/i, 'it had ended');
      const none = await t.ask({ stop: job.replace(/job-\w+/, 'job-zzzz') });
      t.has(none.text, /no job|no such|unknown|not know/i, 'there is no such job');
    }),
    ...['evaluate', 'waitForFunction'].map((method) =>
      check(
        `stopping page code in ${method} warns on stop and on collection, in just the tab that runs it`,
        async (t) => {
          const { tab } = await t.run(`await page.goto(${js(t.page('/busy'))}); await page.fill('#text', 'draft')`);
          const other = await t.run(`await page.goto(${js(t.page('/plain'))})`);
          const { job, answer } = await begin(
            t,
            `const busy = await tab(${js(tab)}); await busy.${method}(async () => {
          tell('counting');
          for (let i = 1; i <= 300; i++) {
            document.body.dataset.count = i;
            await new Promise(done => setTimeout(done, 100));
          }
        })`,
            other.tab,
          );
          await until('the counter to start', () => t.told('counting').length);
          const stopped = await t.ask({ stop: job });
          const count = async () => Number(await t.witness.page(tab, 'document.body.dataset.count'));
          const first = await count();
          await until('the counter to advance after stop', async () => (await count()) > first);
          for (const reply of [stopped, await t.ask({ job })]) {
            const warning = reply.ours.find((line) => /page.*may continue/i.test(line)) ?? '';
            t.is(warning.includes(tab) && !warning.includes(other.tab), 'only the busy tab is named', reply.text);
          }
          await answer;
          t.is((await t.witness.page(tab, 'document.querySelector("#text").value')) === 'draft', 'the draft stays');
        },
      ),
    ),
    check('a stopped script that had several tabs leaves them usable, and they are named', async (t) => {
      const { job, answer } = await begin(
        t,
        `const a = await open(${js(t.page('/busy', { n: 'a' }))}); const b = await open(${js(t.page('/busy', { n: 'b' }))}); log('both open'); await sleep(1e6)`,
      );
      await until('both tabs', () => t.site.loads.filter((l) => l.k === t.k).length >= 2);
      await sleep(1500);
      for (const reply of [await t.ask({ stop: job }), await t.ask({ job })])
        t.hasNot(reply.told, /page.*may continue/i, 'a script that only waited left no page code');
      const said = await answer;
      t.is(
        typeof said !== 'string' && said.tabs.length >= 2,
        'its answer names both',
        typeof said === 'string' ? said : said.text,
      );
    }),
  ],
});
