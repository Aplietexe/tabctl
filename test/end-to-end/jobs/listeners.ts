// page.on() after its script has ended. It goes on recording, for longer than an unused tab stays connected, and acts
// on nothing, also while another script runs there.
import { check, js, set } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { sleep } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';

export const listeners = set('listeners', {
  options: { atOnce: 1 },
  pages: {
    '/quiet': page(
      'Quiet',
      `${FILLER}<button id="b" onclick="tell('clicked')">Button</button><input id="i" oninput="tell('typed')">
      <button id="ask" onclick="tell('answered', confirm('Sure?'))">Ask</button><script>
      // The browser says that an answer is there in full only once the page has read it.
      const ping = () => fetch('/count?ping&k=' + K).then((r) => r.text())</script>`,
    ),
    '/busy': page(
      'Busy',
      `${FILLER}<button id="b">Nothing</button><script>let n = 0;
      setInterval(() => { n++; fetch('/count?n=' + n + '&k=' + K); console.log('said ' + n); setTimeout(() => { throw new Error('thrown ' + n) }) }, 2000)</script>`,
    ),
  },
  routes: { '/count': (_, res) => reply(res, 200, 'counted') },
  checks: [
    check('once its script has ended, a listener records and does nothing in any tab', async (t) => {
      const before = await t.bench.person(t.page('/quiet', { whose: 'person' }));
      t.bench.noLongerUntouched(before);
      const own = await t.run(`await page.goto(${js(t.page('/quiet'))}); return 1`);
      const persons = own.tab.replace(/\d+$/, String(before));
      const acts = [
        `page.click('#b')`,
        `page.locator('#b').click()`,
        `page.keyboard.press('a')`,
        `page.fill('#i', 'x')`,
        `page.evaluate(() => b.click())`,
        `page.goto('about:blank')`,
        `page.close()`,
        `open('about:blank')`,
        `tab(${js(own.tab)})`,
        `chrome('tabs.remove', ${js(own.tab)})`,
        `context.newPage()`,
        `context.clearCookies()`,
        `context.request.get(${js(`${t.site.url}/count?own&k=${t.k}`)})`,
      ];
      const listen = `store.seen = []; page.on('response', async (r) => {
        if (!r.url().includes('?ping')) return;
        store.seen.push(r.status() + ' ' + (await r.text()) + ' ' + r.request().method() + ' in ' + page.url()); log('one more');
        const run = [${acts.map((act) => `() => ${act}`).join()}];
        store.tried = await Promise.all(run.map((act) => act().then(() => 'done', (e) => e.message)));
      }); return 'listens'`;
      for (const tab of [own.tab, persons]) {
        const r = await t.run(listen, { tab });
        t.has(r.rest, /listens/, 'the first script');
      }
      const loads = t.site.loads.length;
      // Nobody uses the tab of the person now, and another script the one of the agent.
      await t.witness.page(before, 'ping()');
      await t.run(`await page.evaluate(() => ping()); await sleep(1000); return 1`, { tab: own.tab });
      await sleep(500);
      for (const tab of [own.tab, persons]) {
        const r = await t.run(`return [store.seen, store.tried]`, { tab });
        t.has(r.rest, /200 counted GET in http/, `${tab}: it recorded what the server said`);
        const refused = r.rest.match(/has ended\./g)?.length;
        t.is(refused === acts.length, `${tab}: every try to act failed, with the reason`, r.rest);
        await t.run(`page.removeAllListeners(); return 1`, { tab });
      }
      t.is(!t.told('clicked').length && !t.told('typed').length, 'no click and no key arrived', t.told('clicked'));
      t.is(t.site.loads.length === loads, 'no page was loaded');
      t.is(!t.hits('/count').some((h) => h.query.has('own')), 'and nothing was sent');
    }),
    check('whatever Playwright calls of a script: its agent hears that it failed, where and why', async (t) => {
      const fails = `() => { throw new Error('broken-' + K) }`;
      const calls: readonly (readonly [set: string, does: string])[] = [
        [`page.on('request', ${fails})`, `page.evaluate(() => ping())`],
        [
          `page.once('request', async () => { await sleep(50); throw new Error('broken-' + K) })`,
          `page.evaluate(() => ping())`,
        ],
        [`context.on('request', ${fails})`, `page.evaluate(() => ping())`],
        [`page.route('**/count*', ${fails})`, `page.evaluate(() => void ping())`],
        [
          `context.route('**/count*', async () => { await sleep(50); throw new Error('broken-' + K) })`,
          `page.evaluate(() => void ping())`,
        ],
        [
          `page.route('**/count*', async (r) => { await r.continue(); K = 'twice-' + K; await r.continue() })`,
          `page.evaluate(() => void ping())`,
        ],
        [
          `page.routeWebSocket('**/talk', ${fails})`,
          `page.evaluate(() => void new WebSocket('ws://' + location.host + '/talk'))`,
        ],
        [
          `page.routeWebSocket('**/talk', (s) => s.onMessage(${fails}))`,
          `page.evaluate(() => { const s = new WebSocket('ws://' + location.host + '/talk'); s.onopen = () => s.send('hello') })`,
        ],
        [
          `page.addLocatorHandler(page.locator('#ask'), ${fails})`,
          `page.click('#b', { timeout: 2000 }).catch(() => {})`,
        ],
        [`setTimeout(${fails}, 50)`, `0`],
      ];
      await Promise.all(
        calls.map(async ([set, does], i) => {
          const agent = await t.agent();
          const r = await agent.ask({
            code: `let K = 'it${i}'; await page.goto(${js(t.page('/quiet'))});\nawait ${set};\nawait ${does}; await sleep(500); return 'end'`,
          });
          t.has(r.rest, /^end$/m, `${set}: the script goes on`);
          const why = set.includes('twice')
            ? /failed at line 2\b.*\n?.*already handled/i
            : RegExp(`failed at line 2\\b[^]*broken-it${i}`);
          t.has(r.told, why, `${set}: told`);
        }),
      );
    }),
    check('after such an error Playwright goes on as it does without tabctl', async (t) => {
      const fails = `() => { throw new Error('broken') }`;
      const go = `await page.goto(${js(t.page('/quiet'))});`;
      const [route, socket] = await Promise.all([
        t.run(`${go} await page.route('**/count*', ${fails}); await page.evaluate(() => void ping()); await sleep(300);
          await page.unrouteAll({ behavior: 'wait' }); return 'taken off'`),
        t.run(`${go} await page.routeWebSocket('**/talk', ${fails}); await page.evaluate(() => {
            new WebSocket('ws://' + location.host + '/talk').onopen = () => tell('opened') }); await sleep(800); return 'waited'`),
      ]);
      t.has(route.rest, /taken off/, 'nobody waits for a function that has failed');
      t.has(socket.rest, /waited/, 'the script goes on');
      t.is(t.told('opened').length === 0, 'the page has no web socket that nobody answers', t.told('opened'));
      for (const r of [route, socket]) t.is(r.told.split('broken').length === 3, 'told once, with its line', r.told);
    }),
    check('the next script takes off the one listener that it finds in `store`, and the others stay', async (t) => {
      const { tab } = await t.run(`await page.goto(${js(t.page('/quiet'))}); store.heard = [];
        const hears = (who) => (r) => { if (r.url().includes('?ping')) store.heard.push(who); };
        store.first = hears('first'); page.on('response', store.first); page.on('response', hears('other')); return 1`);
      const ping = `await page.evaluate(() => ping()); await sleep(300); return store.heard.splice(0).join()`;
      t.has((await t.run(ping, { tab })).rest, /^first,other$/m, 'both hear at first');
      const off = await t.run(`page.off('response', store.first); ${ping}`, { tab });
      t.has(off.rest, /^other$/m, 'and then only the other');
    }),
    check('a listener of a script that has ended takes away none of the script that runs there now', async (t) => {
      const { tab } = await t.run(
        `await page.goto(${js(t.page('/quiet'))}); page.on('request', () => page.removeAllListeners()); return 1`,
      );
      const r = await t.run(
        `let seen = 0; page.on('response', (r) => { if (r.url().includes('?ping')) seen++; }); await page.evaluate(() => ping()); await sleep(300); return 'saw ' + seen`,
        { tab },
      );
      t.has(r.rest, /saw 1/, 'the answer after that request');
    }),
    check('a question of a page is not answered by the listener of a script that has ended', async (t) => {
      const before = await t.bench.person(t.page('/quiet', { whose: 'person' }));
      t.bench.noLongerUntouched(before);
      const own = await t.run(`await page.goto(${js(t.page('/quiet'))}); return 1`);
      const persons = own.tab.replace(/\d+$/, String(before));
      const listen = `store.heard = []; page.on('dialog', (d) => { store.heard.push(d.message()); return d.accept().catch((e) => store.heard.push(e.message)); }); return 'listens'`;
      let answers = 0;
      const answered = async (yes: boolean) =>
        (await t.heard('answered', ++answers)) && t.told('answered').at(-1)?.data === yes;
      for (const tab of [persons, own.tab]) {
        await t.run(listen, { tab });
        const ask = `await page.click('#ask');`;
        const r = await t.run(`${ask} return store.heard`, { tab });
        t.is(await answered(false), `${tab}: it is as if nobody had listened`, r.text);
        t.has(r.text, /Sure\?[\s\S]*has ended\./, `${tab}: it heard the question, and why it could not answer`);
        t.has(r.told, /The page asked/, `${tab}: and the script that runs there is told`);
        const mine = await t.run(`page.on('dialog', (d) => d.accept()); ${ask} return 1`, { tab });
        t.is(await answered(true), `${tab}: that one can answer`, mine.text);
        await t.run(`page.removeAllListeners(); return 1`, { tab });
      }
    }),
    check(
      'a listener records between calls, for longer than an unused tab stays connected',
      async (t) => {
        const go = `await page.goto(${js(t.page('/busy'))}); `;
        const [listens, never, stopped] = await Promise.all([
          t.run(
            `${go} store.seen = []; page.on('request', (r) => store.seen.push(r.url())); page.on('console', (m) => store.seen.push(m.text())); page.on('pageerror', (e) => store.seen.push(e.message)); return 1`,
          ),
          t.run(`${go} await page.click('#b'); return 1`),
          t.run(
            `${go} page.on('request', () => 0); await page.waitForEvent('request'); page.removeAllListeners('request'); return 1`,
          ),
        ]);
        const at = Date.now();
        const connected = async (tab: string) => (await t.witness.connected()).includes(numberOf(tab));
        t.is(await connected(never.tab), 'right after a script its tab is still connected');
        await sleep(40_000);
        t.is(await connected(listens.tab), 'after 40 seconds the one that listens is connected');
        await sleep(50_000 - 0);
        const late = {
          listens: await connected(listens.tab),
          never: await connected(never.tab),
          stopped: await connected(stopped.tab),
        };
        t.is(late.listens && !late.never && !late.stopped, 'after a minute and a half only that one is', late);
        const seconds = Math.floor((Date.now() - at) / 1000);
        const r = await t.run(`return store.seen.join('\\n')`, { tab: listens.tab });
        const last = (kind: RegExp) => Math.max(0, ...[...r.text.matchAll(kind)].map((m) => Number(m[1])));
        const numbers = {
          requests: last(/count\?n=(\d+)/g),
          console: last(/said (\d+)/g),
          errors: last(/thrown (\d+)/g),
        };
        t.is(
          Object.values(numbers).every((n) => n * 2 > seconds - 10),
          'requests, console and errors, all of that time',
          { seconds, numbers },
        );
        const has = Array.from({ length: 20 }, (_, i) => i + 2).filter((n) => !r.text.includes(`said ${n}\n`));
        t.is(has.length === 0, 'without a gap', has);
        await t.run(`page.removeAllListeners(); return 1`, { tab: listens.tab });
      },
      { within: 150_000 },
    ),
  ],
});
