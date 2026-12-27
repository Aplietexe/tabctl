// Functions that a script gives to its page (exposeFunction, exposeBinding) and web sockets that it answers instead of
// the server (routeWebSocket). They are there after each load and in every frame, in its own tabs only, and gone with
// the script. The page lists all it finds on its window, so gone by name is not enough.
import { createHash } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { check, field, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { until } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';

/** Asks for the function of the script in its first line, as a page does that knows of it. */
const ASKS = `<script>
  const asks = async (x) => typeof window.ask === 'function' ? window.ask(x) : 'nobody is there';
  const first = asks('first');
  first.then((answer) => tell('first', answer));
</script>`;
/** What a web socket of the page gets for what it sends. */
const TALKS = `<script>
  const talks = (path) => new Promise((done) => {
    const got = [];
    const s = new WebSocket('ws://' + location.host + path + '?k=' + K);
    s.onopen = () => s.send('hello');
    s.onmessage = (e) => { got.push(e.data); s.close(4000, 'enough'); };
    s.onclose = (e) => done([...got, e.code, e.reason].join(' '));
  });
  const first = talks('/talk');
  first.then((answer) => tell('first', answer));
</script>`;
/** A web socket that says "tick" for as long as the page has it. */
function ticks(res: ServerResponse): void {
  const { socket, req } = res;
  const key = `${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`;
  const accept = createHash('sha1').update(key).digest('base64');
  const lines = ['HTTP/1.1 101 Switching Protocols', 'Upgrade: websocket', 'Connection: Upgrade'];
  socket?.write([...lines, `Sec-WebSocket-Accept: ${accept}`, '', ''].join('\r\n'));
  const tick = Buffer.concat([Buffer.from([0x81, 4]), Buffer.from('tick')]);
  const timer = setInterval(() => socket?.write(tick), 50);
  socket?.on('close', () => clearInterval(timer));
}

/** Says what the page finds on its window that the browser did not put there. */
const LOOKS = `<script>
  const looks = () => Reflect.ownKeys(window).map(String).concat(String(WebSocket).includes('[native code]') ? [] : 'another WebSocket').sort();
  tell('looks', { who: new URLSearchParams(location.search).get('who'), found: looks() });
</script>`;

const answers = `(x) => 'heard ' + x`;
const FUNCTIONS = [
  { name: 'page.exposeFunction', code: `await page.exposeFunction('ask', ${answers})` },
  { name: 'page.exposeBinding', code: `await page.exposeBinding('ask', (from, x) => 'heard ' + x)` },
  { name: 'context.exposeFunction', code: `await context.exposeFunction('ask', ${answers})` },
  { name: 'context.exposeBinding', code: `await context.exposeBinding('ask', (from, x) => 'heard ' + x)` },
];
const plays = (who: string) => `(s) => s.onMessage((x) => s.send('${who} heard ' + x))`;
const SOCKETS = ['page', 'context'].map((who) => ({
  name: `${who}.routeWebSocket`,
  code: `await ${who}.routeWebSocket('**/talk*', ${plays(who)})`,
  answer: `${who} heard hello 4000 enough`,
}));

const said = (t: Test) => t.told('first').map((x) => ({ at: `${x.path} of ${x.host}`, answer: x.data }));

const listed = (list: unknown): string[] => (Array.isArray(list) ? list.map(String) : ['the page did not say']);
/** What the pages of `who` found, one list for each load. */
const found = (t: Test, who: string): string[][] =>
  t.told('looks').flatMap((x) => (field(x.data, 'who') === who ? [listed(field(x.data, 'found'))] : []));

/** The tab of A. */
const tabOfA = (t: Test) =>
  until('the tab', async () => (await t.witness.tabs()).find((x) => x.url === t.page('/looks', { who: 'mine' })));

/** A gives something to its page and keeps running. Another agent and the person use theirs, and then A ends. */
async function nobodyElse(t: Test, code: string): Promise<void> {
  const url = (who: string) => t.page('/looks', { who });
  const look = async (tab: number | string) => listed(await t.witness.page(tab, 'looks()'));
  const [a, b] = await Promise.all([t.agent(), t.agent()]);
  const person = await t.witness.open(url('person'), { active: false });
  const [plain = []] = await until('the page of the person', () => found(t, 'person').length && found(t, 'person'));
  const more = (list: readonly string[] | undefined) =>
    list?.filter((name) => !plain.includes(name)) ?? ['nothing seen'];
  // Both are connected before A begins.
  const early = await b.ask({ code: `await page.goto(${js(url('early'))})` });
  await b.ask({ code: 'return page.title()', tab: `here/${t.kind}:${person}` });

  const running = a.ask({
    code: `await page.goto(${js(url('mine'))}); ${code}; await page.reload();
      await page.waitForFunction(() => window.enough, undefined, { timeout: 40_000 }); return 'A ended'`,
  });
  await until('the page of A', () => found(t, 'mine').length === 2, 40_000);
  const late = await b.ask({ code: `await page.goto(${js(url('late'))})` });
  t.is(more(found(t, 'mine')[1]).length > 0, 'the page of A has it from its first line', found(t, 'mine'));
  const telling = more(found(t, 'mine')[1]).filter((name) => /playwright|__pw|tabctl/i.test(name));
  t.is(!telling.length, 'but no name that says whose it is', telling);
  t.is(!more(await look(early.tab)).length, 'nothing in the tab of another agent', more(await look(early.tab)));
  t.is(!more(await look(person)).length, 'nothing in a tab of the person', more(await look(person)));
  t.is(!more(found(t, 'late')[0]).length, 'nothing in one that opened later', more(found(t, 'late')[0]));

  const tab = await tabOfA(t);
  await t.witness.page(tab.id, 'window.enough = true');
  const ended = await running;
  t.has(ended.text, /A ended/, 'A ended well');
  const left = more(await look(tab.id)).filter((name) => name !== 'enough');
  t.is(!left.length, 'nothing is left in the page of A', left);
  await a.ask({ code: `await page.reload()`, tab: ended.tab });
  await until('the page of A again', () => found(t, 'mine').length === 3);
  t.is(!more(found(t, 'mine')[2]).length, 'and nothing in the next one', more(found(t, 'mine')[2]));
  t.is(numberOf(late.tab) !== tab.id, 'each had a tab of its own');
  await t.witness.browser(`chrome.tabs.remove(${person})`);
}

export const exposedFunctions = set('exposed-functions', {
  options: { atOnce: 4 },
  pages: {
    '/looks': page('Looks', `${FILLER}${LOOKS}`),
    '/talks': page('Talks', `${FILLER}${TALKS}`),
    '/inner': page('Inner', ASKS),
    '/leaves': page(
      'Leaves',
      `${FILLER}<button id="go" onclick="ask('leaves ' + new URLSearchParams(location.search).get('n')); location.href = '/plain?k=' + K">Go</button>`,
    ),
    '/frames': page(
      'Frames',
      `${ASKS}${FILLER}<iframe name="same"></iframe><iframe name="other"></iframe><script>
        const other = location.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
        document.querySelector('[name=same]').src = '/inner?k=' + K;
        document.querySelector('[name=other]').src = 'http://' + other + ':' + location.port + '/inner?k=' + K;
      </script>`,
    ),
  },
  routes: { '/ticks': (_, res) => ticks(res) },
  checks: [
    ...FUNCTIONS.map(({ name, code }) =>
      check(
        `${name}: in the page that is there, and after each load from its first line, in every frame`,
        async (t) => {
          const r = await t.run(`await page.goto(${js(t.page('/looks'))}); ${code};
          const got = [await page.evaluate(() => ask('there'))];
          const all = async (ask) => { for (const f of page.frames()) { await f.waitForLoadState(); got.push(await f.evaluate(ask)); } };
          await page.goto(${js(t.page('/frames'))}); await all(() => first);
          await page.reload(); await all(() => asks('frame'));
          return got.join(' | ')`);
          t.has(r.text, /heard there( \| heard first){3}( \| heard frame){3}/, 'the page and its frames get an answer');
          await t.heard('first', 6);
          const all = said(t);
          t.is(
            all.length === 6 && all.every((x) => x.answer === 'heard first'),
            'each document in its first line',
            all,
          );
          t.is(new Set(all.map((x) => x.at)).size === 3, 'also that of another site', all);
        },
      ),
    ),
    check('what such a function returns and throws arrives, and it knows where it was called', async (t) => {
      const r = await t.run(`
        await page.exposeFunction('ask', (what, ...rest) => {
          if (what === 'throw') throw new TypeError('not today');
          return { what, rest, day: new Date(0) };
        });
        await page.exposeBinding('who', ({ page: p, frame, context: c }) => [p === page, frame.name(), c === context]);
        await page.goto(${js(t.page('/frames'))});
        const other = page.frame('other');
        await other.waitForLoadState();
        return JSON.stringify([
          await page.evaluate(async () => { const x = await ask('a', 1, [2]); return [x.what, x.rest, x.day instanceof Date]; }),
          await page.evaluate(() => ask('throw').then(() => 'fine', (e) => [e.name, e.message])),
          await other.evaluate(() => who()),
          await page.evaluate(() => Promise.all(Array.from({ length: 200 }, (_, n) => ask(n))).then((l) => l.every((x, n) => x.what === n))),
        ])`);
      const right = [['a', [1, [2]], true], ['TypeError', 'not today'], [true, 'other', true], true];
      t.is(r.text.includes(js(right)), 'as in Playwright', r.text);
    }),
    check('a call arrives also when the page leaves right after it', async (t) => {
      const r = await t.run(`
        const heard = [];
        await page.exposeFunction('ask', (x) => void heard.push(x));
        for (let n = 0; n < 10; n++) {
          await page.goto(${js(t.page('/leaves'))} + '&n=' + n);
          await page.click('#go');
          await page.waitForURL('**/plain*');
        }
        return heard.join()`);
      const all = Array.from({ length: 10 }, (_, n) => `leaves ${n}`).join();
      t.is(r.text.includes(all), 'all ten arrived, in their order', r.text);
    }),
    ...SOCKETS.map(({ name, code, answer }) =>
      check(`${name}: the script answers instead of the server, also after each load`, async (t) => {
        const r = await t.run(`await page.goto(${js(t.page('/looks'))}); ${code};
          await page.goto(${js(t.page('/talks'))}); await page.evaluate(() => first);
          await page.reload(); await page.evaluate(() => first);
          return page.evaluate(() => talks('/talk'))`);
        t.is(r.text.includes(answer), 'the page gets the answer of the script', r.text);
        await t.heard('first', 2);
        t.is(said(t).length === 2 && said(t).every((x) => x.answer === answer), 'from its first line', said(t));
        t.is(t.hits('/talk').length === 0, 'and the server got nothing');
      }),
    ),
    check(
      'for a web socket, what is set for the page comes before what is set for all, and the rest goes to the server',
      async (t) => {
        const r = await t.run(`
        await page.routeWebSocket('**/talk*', ${plays('page')});
        await context.routeWebSocket('**/{talk,chat}*', ${plays('context')});
        await page.goto(${js(t.page('/talks'))});
        return page.evaluate(async () => [await talks('/talk'), await talks('/chat'), await talks('/none')].join(' | '))`);
        t.has(r.text, /page heard hello 4000 enough \| context heard hello 4000 enough \| 1006/, 'who answered');
        t.is(
          t.hits('/chat').length === 0 && t.hits('/none').length === 1,
          'what the server got',
          t.hits('/none').length,
        );
      },
    ),
    ...[...FUNCTIONS, ...SOCKETS].map(({ name, code }) =>
      check(`${name}: nothing of it in any other tab, and nothing is left when the script has ended`, (t) =>
        nobodyElse(t, code),
      ),
    ),
    check(
      'of web sockets still open at the end, one with its server goes on, and one the script played breaks',
      async (t) => {
        const r = await t.run(`
        await page.routeWebSocket('**/ticks*', (s) => void s.connectToServer());
        await page.routeWebSocket('**/talk*', ${plays('page')});
        await page.goto(${js(t.page('/looks'))});
        await page.evaluate(() => {
          const open = (path) => new WebSocket('ws://' + location.host + path + '?k=' + K);
          window.ticks = 0;
          open('/ticks').onmessage = () => ticks++;
          const talk = open('/talk');
          talk.onopen = () => talk.send('hello');
          talk.onmessage = (e) => { window.answer = e.data; };
          talk.onclose = (e) => tell('closed', [e.code, e.wasClean]);
        });
        await page.waitForFunction(() => window.answer && ticks > 2);
        return page.evaluate(() => window.answer)`);
        t.has(r.text, /page heard hello/, 'both were open');
        await t.heard('closed');
        t.is(js(t.told('closed').map((x) => x.data)) === '[[1006,false]]', 'one broke', t.told('closed'));
        const now = async () => Number(await t.witness.page(r.tab, 'ticks'));
        const before = await now();
        t.is(await until('more of the server', async () => (await now()) > before + 3), 'the other goes on');
      },
    ),
    check('a function handed to evaluate() or addInitScript() works, and is gone with the script', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/looks', { who: 'mine' }))});
        const answers = (x) => 'heard ' + x; const how = { exposeFunctions: true };
        // Many, because what a page still has when the answer comes can be gone a moment later.
        await page.addInitScript((all) => { window.early = all[0]('early'); }, Array(120).fill(answers), how);
        await page.reload();
        return [
          await page.evaluate(() => window.early),
          await page.evaluate((f) => f('page'), answers, how),
          await page.locator('body').evaluate((_, { f }) => f('body'), { f: answers }, how),
        ].join()`);
      t.has(r.text, /heard early,heard page,heard body/, 'each works');
      const [plain = []] = found(t, 'mine');
      const left = listed(await t.witness.page(r.tab, 'looks()')).filter((name) => !plain.includes(name));
      t.is(left.join() === 'early', 'only what the script itself put there is left', left);
    }),
    // By itself: the list of jobs does not say whose a job is.
    check(
      'a tab whose script was stopped has nothing left, and a later script can give the same again',
      async (t) => {
        const give = `for (const [who, on] of Object.entries({ page, context })) {
          await on.exposeFunction(who + 'Ask', ${answers});
          await on.routeWebSocket('**/' + who, ${plays('it')}); }
          await page.reload();`;
        const a = await t.agent();
        const stopped = a.tryTo({
          code: `await page.goto(${js(t.page('/looks', { who: 'mine' }))}); ${give} await sleep(1e6)`,
        });
        await until('its page to have them', () => found(t, 'mine').length === 2, 30_000);
        const [job] = /[\w.-]+\/(?:chrome|vivaldi)[^\s"']*\/job-\w+/.exec((await t.ask({ job: 'list' })).text) ?? [];
        await t.ask({ stop: job ?? 'there is no job' });
        const tab = `here/${t.kind}:${(await tabOfA(t)).id}`;
        t.is(typeof (await stopped) !== 'undefined', 'it was stopped');
        const next = await t.run(
          `await page.reload(); ${give} return page.evaluate(async () => [await pageAsk('b'), await contextAsk('c')].join())`,
          { tab },
        );
        t.has(next.text, /heard b,heard c/, 'the second works');
        await t.run(`await page.reload()`, { tab });
        await until('all loads', () => found(t, 'mine').length === 5);
        const [plain = [], first = [], after = [], second = [], last = []] = found(t, 'mine');
        const more = plain.length + 3;
        t.is(first.length >= more && second.length >= more, 'both had them', [plain, first, second]);
        t.is(after.join() === plain.join() && last.join() === plain.join(), 'and then they are gone', [after, last]);
      },
      { alone: true },
    ),
  ],
});
