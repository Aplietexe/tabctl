// What a script sets up, such as routes, headers, init scripts, being offline or listeners, holds in its own tabs
// only. It is looked for in a tab of another agent and in one of the person.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { until } from '../support/wait.ts';

/** A page of agent B or of the person, while a script of A has something set up. It asks its server and reports. */
const PROBE = page(
  'Probe',
  `${FILLER}<button id="go" onclick="go()">Go</button><script>
    async function go() {
      const answer = await fetch('/data?k=' + K).then((r) => r.text(), (e) => 'failed ' + e.name);
      tell('probe', { who: new URLSearchParams(location.search).get('who'), answer, online: navigator.onLine, year: new Date().getFullYear(), extra: window.extra ?? 'none' });
    }</script>`,
);

interface Seen {
  readonly who: string;
  readonly answer: string;
  readonly online: boolean;
  readonly year: number;
  readonly extra: string;
}
// The page above makes exactly these fields.
const probes = (t: Test) => t.told('probe').map((x) => x.data as Seen);

/** A sets something up in its own tab and keeps running; meanwhile B and the person use theirs. */
async function meanwhile(t: Test, setUp: string): Promise<{ mine: Seen; others: Seen[]; text: string }> {
  const [a, b] = await Promise.all([t.agent(), t.agent()]);
  const go = (who: string) =>
    `await page.goto(${js(t.page('/probe', { who }))}); await page.click('#go'); await sleep(300);`;
  // A tab of B that was there before.
  const early = await b.ask({ code: go('early') });
  const person = await t.witness.open(t.page('/probe', { who: 'person' }), { active: false });
  const running = a.ask({ code: `${setUp}; ${go('mine')} await sleep(4000); return 'A ended'` });
  await until('the tab of A', () => probes(t).some((x) => x.who === 'mine')).catch(() => undefined);
  await Promise.all([
    b.ask({ code: `await page.click('#go'); await sleep(300)`, tab: early.tab }),
    b.ask({ code: go('late') }),
    t.witness.page(person, 'go()'),
  ]);
  const { text } = await running;
  await t.witness.browser(`chrome.tabs.remove(${person})`);
  const mine = probes(t).find((x) => x.who === 'mine');
  if (!mine) throw new Error(`the tab of A reported nothing: ${text}`);
  return { mine, others: probes(t).filter((x) => x.who !== 'mine'), text };
}

const untouched = (x: Seen) => x.answer === 'the data' && x.online && x.year < 2090 && x.extra === 'none';

const SET_UPS: { name: string; code: string; mine: (x: Seen) => boolean }[] = [
  {
    name: 'page.route',
    code: `await page.route('**/data*', (r) => r.abort())`,
    mine: (x) => x.answer.startsWith('failed'),
  },
  {
    name: 'context.route',
    code: `await context.route('**/data*', (r) => r.fulfill({ body: 'made up' }))`,
    mine: (x) => x.answer === 'made up',
  },
  {
    name: 'addInitScript',
    code: `await context.addInitScript(() => { window.extra = 'set by A' })`,
    mine: (x) => x.extra === 'set by A',
  },
];

export const isolation = set('isolation', {
  options: { atOnce: 4 },
  pages: { '/probe': PROBE },
  routes: { '/data': (_, res) => reply(res, 200, 'the data') },
  checks: [
    ...SET_UPS.map(({ name, code, mine }) =>
      check(`${name} applies to the tabs of its own script only`, async (t) => {
        const r = await meanwhile(t, code);
        t.is(mine(r.mine), 'it works in its own tab', r);
        t.is(r.others.length >= 4, 'all the others reported', r.others);
        t.is(r.others.every(untouched), 'and changes nothing for the others', r.others);
      }),
    ),
    check('what is set for a page comes before what is set for all, in either order, and goes alone', async (t) => {
      const url = js(t.page('/probe', { who: 'mine' }));
      const har = path.join(t.bench.folder, `${t.k}.har`);
      writeFileSync(
        har,
        JSON.stringify({ log: { version: '1.2', creator: { name: 'a', version: '1' }, entries: [] } }),
      );
      const ask = `const data = (at = page) => at.evaluate(() => fetch('/data?k=' + K).then((r) => r.text(), () => 'failed'));`;
      const code = `await page.goto(${url}); ${ask}
        const got = {}; const all = '**/data*';
        const say = (who) => (r) => r.fulfill({ body: who });
        await page.route(all, say('page')); await context.route(all, say('context'));
        const later = await open(${url});
        got.first = [await data(), await data(later)];
        await page.unrouteAll(); got.pages = [await data()];
        await page.route(all, (r) => r.fallback()); got.passedOn = [await data()];
        await page.route(all, say('page')); await context.unrouteAll(); got.contexts = [await data(), await data(later)];
        await page.unrouteAll(); await (await context.route(all, say('context'))).dispose(); got.disposed = [await data()];
        await (await context.addInitScript(() => { window.extra = 'stays' })).dispose();
        await page.reload(); got.script = [await page.evaluate(() => window.extra ?? 'none')];
        const late = async (run) => (await run().then(() => 'no error', (e) => e.message)).match(/\\d+ ?ms/)?.[0];
        page.setDefaultTimeout(310); context.setDefaultTimeout(320); context.setDefaultNavigationTimeout(330);
        got.times = [await late(() => page.click('#none')), await late(() => page.waitForURL('**/none')),
          await late(() => later.click('#none')), await late(() => later.waitForURL('**/none')), await late(() => context.waitForEvent('page'))];
        await page.routeFromHAR(${js(har)}, { url: all }); got.har = [await data()];
        return Object.entries(got).map(([what, one]) => what + ': ' + one.join()).join('\\n')`;
      const r = await t.run(code);
      t.is(r.ok, 'it ran', r.text);
      for (const line of [
        'first: page,context',
        'pages: context',
        'passedOn: context',
        'contexts: page,the data',
        'disposed: the data',
        'script: none',
        'times: 310ms,310ms,320ms,330ms,320ms',
        'har: failed',
      ])
        t.is(r.rest.split('\n').includes(line), line, r.rest);
      const next = await t.run(`${ask} return await data()`, { tab: r.tab });
      t.has(next.rest, /^the data$/m, 'and the next script finds nothing of it');
    }),
    check('headers for a page and for all add up in either order, and the page’s own wins', async (t) => {
      const r =
        await t.run(`const [a, b] = [{ 'x-one': 'page', 'X-Both': 'page' }, { 'x-two': 'context', 'x-both': 'context' }];
        await page.setExtraHTTPHeaders(a); await context.setExtraHTTPHeaders(b); await page.goto(${js(t.page('/probe', { who: 'first' }))});
        const other = await open('about:blank'); await other.setExtraHTTPHeaders(a); await other.goto(${js(t.page('/probe', { who: 'last' }))});
        await context.request.get(${js(t.page('/probe', { who: 'alone' }))}); return 1`);
      const sent = (who: string) =>
        t.site.hits
          .filter((h) => h.k === t.k && h.query.get('who') === who)
          .map(({ headers }) => ['x-one', 'x-two', 'x-both'].map((name) => headers[name] ?? '-').join())[0];
      t.is(r.ok && sent('first') === 'page,context,page', 'the page first', [sent('first'), r.text]);
      t.is(sent('last') === 'page,context,page', 'the context first', sent('last'));
      t.is(sent('alone') === '-,context,context', 'and a request without a page has those for all', sent('alone'));
    }),
    check('offline applies to the tabs of its own script only', async (t) => {
      const [a, b] = await Promise.all([t.agent(), t.agent()]);
      const early = await b.ask({ code: `await page.goto(${js(t.page('/probe', { who: 'other' }))}); return 1` });
      const loads = t.site.loads.length;
      const running = a.ask({
        code: `await page.goto(${js(t.page('/probe', { who: 'mine' }))}); await context.setOffline(true);
          const says = await page.evaluate(() => fetch('/data?k=' + K).then(() => 'reached', () => 'not reached') );
          await sleep(5000); await context.setOffline(false); return says`,
      });
      await until('the tab of A', () => t.site.loads.slice(loads).some((l) => l.k === t.k));
      const other = await b.ask({
        tab: early.tab,
        code: `await sleep(1500); await page.click('#go'); const p = await open(${js(t.page('/probe', { who: 'other' }))}); await p.click('#go'); await sleep(500)`,
      });
      t.is(probes(t).length === 2 && probes(t).every(untouched), 'tabs of others are online, old and new', {
        seen: probes(t),
        text: other.text,
      });
      t.has((await running).rest, /not reached/, 'its own is not');
    }),
    check('a tab of the person in the same process as the one a script uses notices nothing of it', async (t) => {
      const used = await t.witness.open(t.page('/probe', { who: 'mine' }));
      const from = (await t.run(`return page.url()`)).tab.replace(/\d+$/, String(used));
      // Opened by the first page, it runs in the same process. Chrome keeps some settings for all of a process, such as being offline.
      const beside = t.page('/probe', { who: 'other' });
      await t.witness.page(used, `void window.open(${js(beside)})`, { click: true });
      const other = await until('the tab beside it', async () =>
        (await t.witness.tabs()).find((x) => x.url === beside && x.status === 'complete'),
      );
      // Not 'resize': Chrome's bar that something is being debugged makes every page lower (ARCHITECTURE.md, "What a page could notice").
      const listen = `window.heard = [['online', 'offline', 'languagechange', 'focus', 'blur'].forEach((e) => addEventListener(e, () => heard.push(e))),
        document.addEventListener('visibilitychange', () => heard.push('visibility'))].slice(2)`;
      const look = `JSON.stringify([navigator.onLine, navigator.language, new Date(0).getHours(), innerWidth, matchMedia('print').matches, document.hidden, navigator.maxTouchPoints])`;
      await t.witness.page(other.id, listen);
      const before = await t.witness.page(other.id, look);
      const agent = await t.agent();
      const running = agent.ask({
        tab: from,
        code: `await context.setOffline(true); await page.emulateMedia({ media: 'print' }); await page.click('#go');
          const direct = await context.newCDPSession(page);
          for (const [method, params] of [['Emulation.setTimezoneOverride', { timezoneId: 'Asia/Tokyo' }], ['Emulation.setLocaleOverride', { locale: 'de-DE' }],
            ['Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 }]])
            await direct.send(method, params).then(() => log('done: ' + method), (e) => log('refused: ' + e.message));
          const says = await page.evaluate(() => fetch('/data?k=' + K).then(() => 'reached', () => 'not reached'));
          await fetch(${js(`${t.site.url}/ran?k=${t.k}`)}); await sleep(2500); await context.setOffline(false); return says`,
      });
      // The page cannot say so itself any more.
      await until('the script to be offline', () => t.hits('/ran').length > 0);
      const during = await t.witness.page(other.id, look);
      const online = await t.witness.page(other.id, `fetch('/data?k=' + K).then((r) => r.text(), () => 'failed')`);
      const own = await running;
      t.has(own.rest, /not reached/, 'the script’s own tab was offline');
      t.has(own.told, /onLine/, 'and it is told what its page can still see');
      t.is(own.rest.match(/refused: /g)?.length === 3, 'what would reach the other tab is refused', own.rest);
      t.is(online === 'the data' && during === before, 'the tab beside it stays as it was', { before, during, online });
      const heard = String(await t.witness.page(other.id, 'heard.join()'));
      // SPEC.md, "What you may notice": a click in one of the person's Vivaldi tabs has the keyboard for a moment.
      const rest = t.kind === 'vivaldi' ? heard.replace(/blur,focus,?/, '') : heard;
      t.is(rest === '', 'and its page heard nothing', heard);
      await t.witness.browser(`chrome.tabs.remove([${used}, ${other.id}])`);
    }),
    check('headers set for a script are sent by its own tabs only', async (t) => {
      const [a, b] = await Promise.all([t.agent(), t.agent()]);
      const early = await b.ask({ code: `await page.goto(${js(t.page('/probe', { who: 'other' }))}); return 1` });
      const loads = t.site.loads.length;
      const running = a.ask({
        code: `await context.setExtraHTTPHeaders({ 'x-of-a': 'yes' }); await page.goto(${js(t.page('/probe', { who: 'mine' }))}); await page.click('#go'); await sleep(4000)`,
      });
      await until('the tab of A', () => t.site.loads.slice(loads).some((l) => l.k === t.k));
      await b.ask({
        tab: early.tab,
        code: `await page.click('#go'); const p = await open(${js(t.page('/probe', { who: 'other' }))}); await p.click('#go'); await sleep(500)`,
      });
      await running;
      const from = (who: string) =>
        t.site.hits.filter((h) => h.k === t.k && `${h.query.get('who') ?? ''}${h.headers.referer ?? ''}`.includes(who));
      t.is(
        from('mine').length > 0 && from('mine').every((h) => h.headers['x-of-a'] === 'yes'),
        'its own requests have it',
        from('mine').length,
      );
      t.is(
        from('other').length > 0 && from('other').every((h) => !h.headers['x-of-a']),
        'the others do not',
        from('other').map((h) => h.headers),
      );
    }),
    check('a script hears only what its own tabs do', async (t) => {
      const [a, b] = await Promise.all([t.agent(), t.agent()]);
      const running = a.ask({
        code: `const heard = []; context.on('request', (r) => heard.push(r.url())); context.on('page', (p) => heard.push('new tab ' + p.url()));
          await page.goto(${js(t.page('/probe', { who: 'mine' }))}); await page.click('#go'); await sleep(4000); return heard`,
      });
      await until('the tab of A', () => t.site.loads.some((l) => l.k === t.k));
      await b.ask({
        code: `const p = await open(${js(t.page('/probe', { who: 'other' }))}); await p.click('#go'); await sleep(500)`,
      });
      const person = await t.witness.open(t.page('/probe', { who: 'person' }), { active: false });
      const r = await running;
      await t.witness.browser(`chrome.tabs.remove(${person})`);
      t.has(r.rest, /who=mine[\s\S]*\/data/, 'its own requests');
      t.hasNot(r.rest, /who=(other|person)/, 'and nobody else’s');
    }),
    check('what a script takes off the shared context, or ends there, was its own', async (t) => {
      const [a, b] = await Promise.all([t.agent(), t.agent()]);
      const running = a.ask({
        code: `const heard = []; context.on('request', (r) => heard.push(r.url())); await page.goto(${js(t.page('/probe', { who: 'mine' }))});
          await sleep(4000); await page.click('#go'); await sleep(300);
          const own = await context.request.get(${js(`${t.site.url}/data`)}).then((r) => r.text(), (e) => 'failed: ' + e.message);
          return { heard, own }`,
      });
      await until('the tab of A', () => t.site.loads.some((l) => l.k === t.k));
      const other = await b.ask({
        code: `const said = []; const tries = {
            removeAllListeners: () => context.removeAllListeners(), request: () => context.request.dispose(), close: () => context.close(),
            unrouteAll: () => context.unrouteAll(), emit: () => context.emit('request', 1), tracing: () => context.tracing.start(),
            pause: () => context.debugger.requestPause(), passkeys: () => context.credentials.install(),
            storage: () => context.setStorageState({ cookies: [], origins: [] }), bind: () => context.browser().bind('x') };
          for (const [name, run] of Object.entries(tries)) await (async () => run())().then(() => said.push(name + ' done'), () => said.push(name + ' refused'));
          return said.join()`,
      });
      t.has(
        other.rest,
        /removeAllListeners done,request done,close done,unrouteAll done,emit refused,tracing refused,pause refused,passkeys refused,storage refused,bind refused/,
        'what it asked for',
      );
      const r = await running;
      t.has(r.rest, /who=mine[\s\S]*\/data/, 'the other script still hears its requests');
      t.has(r.rest, /"own":"the data"/, 'and can make some of its own');
    }),
    check('changing the clock of all tabs is refused, with the way to do it for one', async (t) => {
      const other = await t.run(`await page.goto(${js(t.page('/probe', { who: 'other' }))})`);
      const r = await t.run(
        `await page.goto(${js(t.page('/probe', { who: 'mine' }))}); await page.clock.setFixedTime(new Date('2095-01-01')); return 'was done'`,
      );
      t.is(!r.ok, 'it is refused', r.text);
      t.has(r.text, /page|tab/i, 'with a reason');
      const goes = `await Promise.all([page.waitForResponse(/data/), page.click('#go')]); await sleep(300)`;
      await t.run(`${goes}; await page.reload(); await page.click('#go'); await sleep(300)`, {
        tab: other.tab,
      });
      t.is(probes(t).length === 2 && probes(t).every(untouched), 'another tab has the real year', probes(t));
    }),
    check('a tab in use: 10 seconds, then the name of the job that has it, and nothing was done', async (t) => {
      const first = await t.run(`await page.goto(${js(t.page('/plain'))}); return 'ready'`);
      const { tab } = first;
      const other = await t.agent();
      const code = `await page.evaluate(() => tell('has it')); await sleep(16_000); await page.click('#count'); return 'first ended'`;
      const busy = other.ask({ code, tab });
      await t.heard('has it');
      const [named, inside] = await Promise.all([
        t.run(`await page.click('#count'); return 'ran'`, { tab }),
        t.run(`const p = await tab(${js(tab)}); await p.click('#count'); return 'ran'`),
      ]);
      const running = (await t.ask({ job: 'list' })).text.split('\n').filter((l) => /job-\w+.*runn/i.test(l));
      for (const r of [named, inside]) {
        t.is(!r.ok && r.ms > 8500 && r.ms < 14_000, 'it fails after 10 seconds', { ms: r.ms, text: r.text });
        const [, job = '-'] = /job[- ](\w+)/.exec(r.told) ?? [];
        t.is(
          running.some((l) => l.includes(`job-${job}`)),
          'with the job that has it, which still runs',
          { running, text: r.text },
        );
      }
      const done = await busy;
      t.has(done.rest, /first ended/, 'the first is not disturbed');
      t.is(t.told('says').length === 1, 'only its click arrived', t.told('says'));
    }),
    check('a tab in use for 4 seconds: the next script waits and then runs', async (t) => {
      const { tab } = await t.run(`await page.goto(${js(t.page('/plain'))})`);
      const run = (code: string) => t.run(code, { tab });
      const [, second] = await Promise.all([
        run(`await sleep(4000); await page.click('#count'); return 'one'`),
        t.agent().then((a) => a.ask({ code: `await page.click('#count'); return page.innerText('#out')`, tab })),
      ]);
      t.has(second.rest, /[12]/, 'it ran');
      t.is(t.told('says').length === 2, 'both clicks arrived', t.told('says'));
    }),
  ],
});
