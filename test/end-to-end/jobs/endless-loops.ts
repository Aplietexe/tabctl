// A script that keeps the program busy without a pause, from every place where code of a script can run. After 10
// seconds it is ended and its agent hears at which line. The scripts of others go on.
import { check, js, set, type Test } from '../support/checks.ts';
import { sleep, until } from '../support/wait.ts';

/** Every place in a script from which code can run. The loop is on line 4. */
const PLACES: Readonly<Record<string, (go: string, address: string) => string>> = {
  'at the top': (go) => go,
  'after a pause': (go) => `await sleep(50); ${go}`,
  'in a function that is called back': (go) => `[1].forEach(() => { ${go} })`,
  'in a promise that nobody waits for': (go) => `Promise.resolve().then(() => { ${go} }); await sleep(30_000)`,
  'in a chain of promises': () => `for (;;) await null`,
  'in a listener': (go, a) => `page.on('request', () => { ${go} }); await page.goto(${js(a)})`,
  'in a function that the page calls': (go, a) =>
    `await page.goto(${js(a)}); await page.exposeFunction('call', () => { ${go} }); await page.evaluate(() => call())`,
  'in a route': (go, a) => `await page.route('**', () => { ${go} }); await page.goto(${js(a)})`,
};
const LOOP = 'for (;;) {}';

async function loops(t: Test, code: string): Promise<void> {
  const [mine, other] = await Promise.all([t.agent(), t.agent()]);
  await until('the program', async () => (await t.run('return 1')).ok, undefined, 500);
  const before = await t.run(`await page.goto(${js(t.page('/plain'))}); store.n = 1; return 1`);
  const lives = other.ask({
    code: `log('begun'); await fetch(${js(`${t.site.url}/ran?k=${t.k}`)}); await sleep(14_000); return 'the other one ended'`,
  });
  await until('the other script', () => t.hits('/ran').length > 0);
  const start = Date.now();
  const code4 = `const one = 1;\nconst two = 2;\n\n${code}\nreturn 'the end'`;
  const said = await Promise.race([mine.tryTo({ code: code4 }), sleep(25_000)]);
  const ms = Date.now() - start;
  if (!said || typeof said === 'string') return t.is(false, 'its agent gets an answer within 25 seconds', said);
  t.is(!said.ok && !/the end/.test(said.rest), 'it is ended, and its agent is told', said.text);
  t.is(ms > 8000 && ms < 25_000, 'after about 10 seconds', ms);
  t.has(said.text, /\bline 4\b|:4\b/, 'at which line');
  t.has((await lives).rest, /the other one ended/, 'another script goes on');
  const after = await t.run(`await page.click('#count'); return 'store ' + store.n`, { tab: before.tab });
  t.is(/store 1/.test(after.rest) && (await t.heard('click')), 'and so do its tabs', after.text);
}

const checks = Object.entries(PLACES).map(([place, code]) =>
  check(`an endless loop ${place}`, (t) => loops(t, code(LOOP, t.page('/plain')))),
);
// Everything stands still for 10 seconds each time, so nothing can be checked at once.
export const endlessLoops = set('endless-loops', { options: { atOnce: 1 }, checks: checks.slice(0, 4) });
export const endlessLoopsInEvents = set('endless-loops-in-events', { options: { atOnce: 1 }, checks: checks.slice(4) });

/** By itself: in Node's own timers it would end the program with every script in it. */
export const endlessLoopsInTimers = set('endless-loops-in-timers', {
  options: { atOnce: 1 },
  checks: [
    check('an endless loop in a timer', (t) => loops(t, `setTimeout(() => { ${LOOP} }, 50); await sleep(30_000)`)),
  ],
});
