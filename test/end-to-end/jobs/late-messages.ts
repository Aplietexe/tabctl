// One message between the browser and the program comes late, or is the last one. Many runs meet such a moment only by
// chance, so here it is made (test/harness/gate.ts).
import { check, js, set, type Test } from '../support/checks.ts';
import { PATIENCE_MS } from '../../harness/patience.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { sleep, until } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';
import { close, FUNCTIONS, mine } from '../person/persons-tabs.ts';

const seenJobs = (text: string) => [...text.matchAll(/[\w.-]+\/(?:chrome|vivaldi)[^\s"']*\/job-\w+/g)].map(([x]) => x);

/** A tab of its own with this page, that no script has any more. */
async function ready(t: Test, path: string) {
  const { tab } = await t.run(`await page.goto(${js(t.page(path))}); return 1`);
  return { tab, number: numberOf(tab) };
}

/** Starts a script there, as an agent of its own. */
async function begin(t: Test, tab: string, code: string) {
  const agent = await t.agent();
  const before = new Set(seenJobs((await t.ask({ job: 'list' })).text));
  const answer = agent.tryTo({ code, tab });
  const job = async (): Promise<string> =>
    until('the job', async () => seenJobs((await t.ask({ job: 'list' })).text).find((one) => !before.has(one)));
  return { agent, answer, job };
}
const textOf = (said: string | { readonly text: string }): string => (typeof said === 'string' ? said : said.text);

export const lateMessages = set('late-messages', {
  options: { atOnce: 1 },
  pages: {
    '/shop': page(
      'Shop',
      `${FILLER}<button id="go" onclick="tell('bought', Date.now())">Buy</button>
      <button id="really" onclick="tell('answer', confirm('Really send it?'))">Send</button>
      <button id="ask" onclick="fetch('/stock?k=' + K).then((r) => r.text()).then(say, no)">Stock</button>`,
    ),
    '/form': page(
      'Form',
      `${FILLER}<form><input id="secret" type="password" aria-label="Password" oninput="echo.textContent = 'You wrote ' + value"></form><p id="echo"></p>`,
    ),
  },
  routes: { '/stock': (_, res) => reply(res, 200, 'twelve') },
  checks: [
    check('a window silent until the script ends is reopened and named in the answer', async (t) => {
      const { tab, number } = await ready(t, '/shop');
      const held = await t.bench.gate.when({ to: 'program', op: 'attach' }, { does: 'hold', times: 1 });
      try {
        const url = t.page('/shop', { next: 1 });
        const result = t.run(
          `await page.evaluate(() => new Promise(done => { window.finish = done; window.open(${js(url)}) }))`,
          { tab },
        );
        await held.caught;
        await t.witness.page(number, 'window.finish()');
        const answer = await result;
        t.has(answer.told, /opened again/, 'what became of the window');
        const other = answer.tabs.find((name) => name !== tab);
        t.is(
          other !== undefined && (await t.witness.tab(other))?.url === url,
          'the new name belongs to the right page',
          answer.text,
        );
      } finally {
        held.release();
      }
    }),
    check(
      'stopped while the browser still has to say that the mouse moved: nothing is clicked after that',
      async (t) => {
        const { tab, number } = await ready(t, '/shop');
        const rule = { to: 'program', op: 'cdp', method: 'Input.dispatchMouseEvent', tab: number } as const;
        const held = await t.bench.gate.when(rule, { does: 'hold' });
        const { answer, job } = await begin(t, tab, `await page.click('#go'); return 'clicked'`);
        await held.caught;
        const stopped = await t.ask({ stop: await job() });
        const confirmed = Date.now();
        held.release();
        t.has(textOf(await answer), /stop/i, 'its agent is told');
        await sleep(1500);
        // Playwright sends the press right behind the move, so in Chrome it is there before anybody can stop it.
        const before = t.told('bought').map((one) => one.data as number);
        t.is(
          stopped.ok && before.length <= 1 && before.every((at) => at < confirmed),
          'nothing was bought after the stop was confirmed',
          { said: stopped.text, confirmed, before },
        );
        const r = await t.run(`await page.click('#go'); return 'the next one can'`, { tab });
        t.has(r.rest, /the next one can/, 'the tab can be used');
        t.is(await t.heard('bought', before.length + 1), 'and its click arrives, once', t.told('bought'));
      },
    ),
    check('stopped while requests are held back: the next script gets the tab only with that taken back', async (t) => {
      const { tab, number } = await ready(t, '/shop');
      const { answer, job } = await begin(
        t,
        tab,
        `await page.route('**/stock*', (r) => r.fulfill({ body: 'none left' })); await page.click('#ask'); await sleep(1e6)`,
      );
      await until('the made-up answer', async () =>
        /none left/.test(String(await t.witness.page(number, 'document.body.innerText'))),
      );
      const held = await t.bench.gate.when(
        { to: 'program', op: 'cdp', method: 'Fetch.disable', tab: number },
        { does: 'hold' },
      );
      void t.ask({ stop: await job() });
      await held.caught;
      const next = t.run(`return page.evaluate(() => fetch('/stock?k=' + K).then((r) => r.text()))`, { tab });
      await sleep(1500);
      held.release();
      t.has((await next).rest, /twelve/, 'what the server says');
      await answer;
    }),
    check(
      'the word that a tab is gone comes late: the script fails with a reason, and no other tab is clicked',
      async (t) => {
        const { tab, number } = await ready(t, '/shop');
        const held = await t.bench.gate.when({ to: 'program', event: 'removed', tab: number }, { does: 'hold' });
        const { answer } = await begin(
          t,
          tab,
          `for (;;) { await page.click('#go', { timeout: ${PATIENCE_MS} }); await sleep(20) }`,
        );
        await until('some clicks', () => t.told('bought').length > 2);
        await t.witness.browser(`chrome.tabs.remove(${number}).then(() => 0)`);
        await held.caught;
        const other = await t.run(
          `await page.goto(${js(t.page('/shop', { other: 'yes' }))}); await sleep(1500); return 'here'`,
        );
        held.release();
        t.has(textOf(await answer), /closed|gone|no longer/i, 'why it failed');
        const token = await t.witness.page(numberOf(other.tab), 'TOKEN');
        t.is(
          !t.told('bought').some((one) => one.token === token),
          'the other tab was not clicked',
          t.told('bought').length,
        );
      },
    ),
    check(
      'the line breaks before the browser says that it clicked: that is told, and it is not done again',
      async (t) => {
        const { tab, number } = await ready(t, '/shop');
        const pressed = await t.bench.gate.when(
          { to: 'program', op: 'cdp', method: 'Input.dispatchMouseEvent', type: 'mousePressed', tab: number },
          { does: 'cut' },
        );
        const { answer } = await begin(t, tab, `await page.click('#go'); return 'it was clicked'`);
        const said = textOf(await answer);
        pressed.release();
        t.hasNot(said, /^it was clicked/m, 'it is not said to be done');
        t.has(said, /ended|not known|may have/i, 'what is known of it');
        await sleep(1500);
        t.is(t.told('bought').length <= 1, 'at most once', t.told('bought').length);
        const r = await t.run(`return page.title()`, { tab });
        t.has(r.text, /Shop/, 'and the tab goes on with the next program');
      },
    ),
    check(
      'the line breaks while a script acts in a tab of the person: its functions are as before, and its question is theirs',
      async (t) => {
        const m = await mine(t, '/shop');
        const before = await t.witness.page(m.id, FUNCTIONS);
        const cut = await t.bench.gate.when(
          { to: 'program', op: 'cdp', method: 'Input.dispatchMouseEvent', tab: m.id },
          { does: 'cut' },
        );
        const { answer } = await begin(
          t,
          m.tab,
          `await page.route('**/stock*', (r) => r.abort()); await page.click('#go')`,
        );
        await cut.caught;
        await answer;
        t.has((await t.run(`return 'another program'`)).rest, /another program/, 'the next program is there');
        t.is((await t.witness.page(m.id, FUNCTIONS)) === before, 'the same functions');
        await t.witness.page(m.id, `ask.click(), 1`);
        t.is(
          (await t.heard('says')) && t.told('says').at(-1)?.data === 'twelve',
          'nothing is held back',
          t.told('says'),
        );
        void t.witness.page(m.id, `really.click(), 1`, { click: true, within: 4000 }).catch(() => undefined);
        await sleep(2500);
        t.is(!t.told('answer').length, 'nobody answers for the person', t.told('answer'));
        await close(t, m);
      },
    ),
    check('what the page typed is in no answer, also when the word of it is late or never comes', async (t) => {
      for (const does of ['hold', 'drop'] as const) {
        const { tab, number } = await ready(t, '/form');
        const pw = t.vault.fresh('a password whose event is late');
        const held = await t.bench.gate.when({ to: 'program', event: 'password', tab: number }, { does });
        const r = await t.run(
          `await page.evaluate((p) => { secret.value = p; secret.dispatchEvent(new Event('input', { bubbles: true })) }, ${js(pw)});
           return [await page.innerText('#echo'), await look(page)]`,
          { tab },
        );
        t.has(r.rest, /You wrote \(hidden, \d+ characters\)/, `${does}: the length of it`);
        held.release();
      }
    }),
  ],
});
