// What gives up by itself, and when: actions, code in a page, open(). A quick page has to be quick, or always waiting
// the longest time would pass.
import { check, js, set } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { sleep } from '../support/wait.ts';

const seconds = (text: string) => Number(/after (\d+) ms/.exec(text)?.[1] ?? Number.NaN) / 1000;

export const timeLimits = set('time-limits', {
  options: { atOnce: 8 },
  pages: {
    '/quick': page('Quick', FILLER),
    '/late': page('Late', `${FILLER}<script>fetch('/part?k=' + K).then((r) => r.text()).then(say)</script>`),
    '/restless': page(
      'Restless',
      `${FILLER}<script>setInterval(() => { say(Math.random()); fetch('/quick?k=' + K) }, 150)</script>`,
    ),
  },
  routes: {
    '/part': async (_, res) => {
      await sleep(1500);
      reply(res, 200, 'The late part is here');
    },
    '/slow-server': async (hit, res) => {
      await sleep(13_000);
      reply(res, 200, `<title>Slow</title><h1>Slow server</h1>${FILLER}<p>${hit.k}</p>`, 'text/html');
    },
  },
  checks: [
    check('an action with nothing to act on gives up after 10 seconds, or when the script says', async (t) => {
      const code = (more: string) => `await page.goto(${js(t.page('/plain'))}); const start = Date.now();
        try { await page.click('#missing'${more}) } catch { return 'gave up after ' + (Date.now() - start) + ' ms' }`;
      const [normal, short] = await Promise.all([t.run(code('')), t.run(code(', { timeout: 1000 }'))]);
      t.is(seconds(normal.rest) > 9 && seconds(normal.rest) < 14, 'about 10 seconds', normal.text);
      t.is(seconds(short.rest) < 5, 'one second', short.text);
    }),
    check('code in a page may take 20 seconds, busy or waiting', async (t) => {
      const run = (code: string) =>
        t.run(`await page.goto(${js(t.page('/plain'))}); return page.evaluate(() => { ${code} })`);
      const [waits, busy] = await Promise.all([
        run(`return new Promise((ok) => setTimeout(() => ok('waited well'), 20000))`),
        run(`const end = Date.now() + 20000; while (Date.now() < end); return 'worked well'`),
      ]);
      t.has(waits.rest, /waited well/, 'one that waits');
      t.has(busy.rest, /worked well/, 'one that is busy');
    }),
    check('open() is quick on a quick page, and one call shows it', async (t) => {
      const code = `const start = Date.now(); const p = await open(${js(t.page('/quick'))});
        const took = 'opened after ' + (Date.now() - start) + ' ms\\n'; return took + await look(p)`;
      const r = await t.run(code);
      t.is(seconds(r.rest) < 8, 'quickly', r.text);
      t.has(r.rest, /This shop sells/, 'with its text');
    }),
    check('open() waits for content that comes late, and look() has it', async (t) => {
      const r = await t.run(`return look(await open(${js(t.page('/late'))}))`);
      t.has(r.rest, /The late part is here/, 'the late part');
    }),
    check('open() on a page that never rests ends after about 10 seconds', async (t) => {
      const r = await t.run(
        `const start = Date.now(); await open(${js(t.page('/restless'))}); return 'after ' + (Date.now() - start) + ' ms'`,
      );
      t.is(seconds(r.rest) < 14, 'not much more than 10 seconds', r.text);
    }),
    check('open() waits for a slow server first', async (t) => {
      const r = await t.run(`return look(await open(${js(t.page('/slow-server'))}))`);
      t.has(r.rest, /Slow server/, 'the page of a server that needs 13 seconds');
    }),
  ],
});
