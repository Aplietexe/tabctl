// 20 agents at once, each with a connector of its own. Each must get exactly its own things.
import { readFileSync } from 'node:fs';
import { IS_SLOW } from '../../harness/patience.ts';
import { check, field, js, set } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { word } from '../support/wait.ts';

/** In Vivaldi one clicks after the other. Where each click takes long, the last of twenty would have no time left. */
const MANY = IS_SLOW ? 6 : 20;

export const twentyAgents = set('twenty-agents', {
  options: { atOnce: 1 },
  pages: {
    '/order': page(
      'Order',
      `${FILLER}<input id="who" aria-label="Who"><button id="save" onclick="post('/saved', who.value).then((r) => r.text()).then(say)">Save</button>
       <button id="get" onclick="get()">Receipt</button><button id="sure" onclick="say(prompt('Who?'))">Sure</button><script>
         function get() { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['receipt of ' + who.value + ' ' + 'x'.repeat(50000)])); a.download = 'receipt.txt'; a.click(); }</script>`,
    ),
  },
  routes: { '/saved': (hit, res) => void setTimeout(() => res.end(`saved for ${hit.body.toString()}`), 400) },
  checks: [
    check(
      `${MANY} agents fill in the same form, answer its question and download a file with the same name`,
      async (t) => {
        const agents = await Promise.all(Array.from({ length: MANY }, () => t.agent()));
        const start = Date.now();
        const runs = agents.map(async (agent) => {
          const me = word();
          const first = await agent.ask({
            code: `const p = await open(${js(t.page('/order', { me }))}); await p.fill('#who', ${js(me)}); return p.inputValue('#who')`,
          });
          const second = await agent.ask({
            code: `await page.click('#save'); await page.waitForFunction(() => /saved/.test(out.textContent));
            const saved = await page.innerText('#out');
            page.once('dialog', (d) => d.accept(${js(`it is ${me}`)})); await page.click('#sure');
            const [d] = await Promise.all([page.waitForEvent('download'), page.click('#get')]);
            return [saved, await page.innerText('#out'), await give(d)]`,
            tab: first.tab,
          });
          return { me, first, second };
        });
        for (const { me, first, second } of await Promise.all(runs)) {
          t.has(first.rest, new RegExp(me), 'the form has its word');
          t.has(second.rest, new RegExp(`saved for ${me}`), 'its own answer of the server');
          t.has(second.rest, new RegExp(`it is ${me}`), 'its own answer to the question');
          const [file] = second.files;
          t.is(!!file && readFileSync(file, 'utf8').startsWith(`receipt of ${me} `), 'its own file', second.text);
          const strangers = t.hits('/saved').filter((h) => h.body.toString() === me);
          t.is(strangers.length === 1, 'saved once', strangers.length);
        }
        const clicks = t.told('click').filter((x) => field(x.data, 'id') === 'sure').length;
        t.is(clicks === MANY, 'every click arrived', clicks);
        const typed = new Map(t.told('field').map((x) => [x.token, field(x.data, 'value')]));
        t.is(typed.size === MANY, 'each in a page of its own', typed.size);
        t.is(Date.now() - start < 60_000, 'within a minute', Date.now() - start);
      },
      { within: 90_000 },
    ),
  ],
});
