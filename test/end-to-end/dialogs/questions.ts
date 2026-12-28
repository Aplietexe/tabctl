// alert, confirm and prompt, also of new windows that ask as they open. Nobody looks at the tab, so none may wait for
// an answer.
import { check, js, set, type Test } from '../support/checks.ts';
import { PATIENCE_MS } from '../../harness/patience.ts';
import { AFTER, FILLER, goesOn, page, press } from '../support/site/kit.ts';

const NEW = (id: string, code: string) => `<button id="${id}" onclick="${code}">${id}</button>`;

function cancelledEarly(t: Test, report: string): boolean {
  const first = /asked something as it opened.*The answer was Cancel.*\(in here\/(chrome|vivaldi):(\d+)\)/.exec(report);
  if (first?.[1] !== t.kind) return false;
  const tab = Number(first[2]);
  if (!tab || !t.told('answer').some(({ data }) => data === false)) return false;
  for (const { message } of t.bench.gate.log()) {
    if (!('event' in message) || message.is.on !== 'cdp' || message.is.tab !== tab) continue;
    if (message.is.method === 'Page.javascriptDialogOpening') return false;
    if (message.is.method === 'Page.javascriptDialogClosed') return message.is.params['result'] === false;
  }
  return false;
}

export const questions = set('questions', {
  options: { atOnce: 3 },
  pages: {
    '/opens': page(
      'Opens',
      `${FILLER}${AFTER}<a id="link" target="_blank" href="/asks">link</a>
       ${NEW('window', "window.open('/asks?k=' + K)")}${NEW('sized', "window.open('/asks?k=' + K, '', 'width=400,height=300')")}
       ${NEW('far', "window.open(location.origin.replace('127.0.0.1', 'localhost') + '/asks?k=' + K)")}
       ${NEW('written', "const w = window.open(''); w.document.write('<h1>x</h1>'); tell('answer', w.confirm('Is order 12 yours?'))")}
       ${NEW('several', "for (let i = 0; i < 3; i++) window.open('/asks?k=' + K + '&i=' + i)")}`,
    ),
    '/asks': page('Asks', `<script>tell('asked'); tell('answer', confirm('Is order 12 yours?'))</script>${FILLER}`),
    '/in-page': page(
      'In page',
      `${FILLER}${AFTER}<button id="go" onclick="tell('answer', [alert('Saved it'), confirm('Remove this address?'), prompt('Your name?', 'nobody')])">Go</button>`,
    ),
  },
  checks: [
    check('questions of a page: told word by word, with the answer that was given', async (t) => {
      const r = await t.run(press(t, '/in-page', 'go'));
      t.has(r.told, /"Saved it"/, 'the message');
      t.has(r.told, /"Remove this address\?"[^\n]*cancel/i, 'the question and the answer Cancel');
      t.has(r.told, /"Your name\?"/, 'the third');
      t.is(js(t.told('answer')[0]?.data) === '[null,false,null]', 'the page got the same', t.told('answer'));
      await goesOn(t, r);
    }),
    check('a script can answer them itself', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/in-page'))}); page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Ada' : undefined)); await page.click('#go')`,
      );
      t.is(js(t.told('answer')[0]?.data) === '[null,true,"Ada"]', 'the page got them', {
        told: t.told('answer'),
        text: r.text,
      });
    }),
    check('a script cannot answer the next question through an old dialog', async (t) => {
      const r = await t.run(`
        await page.goto(${js(t.page('/in-page'))});
        let first;
        page.on('dialog', async d => {
          if (first) await first.accept().catch(() => {});
          first = d;
          await d.dismiss();
        });
        return await page.evaluate(() => [confirm('Continue?'), confirm('Continue?')]);
      `);
      t.has(r.text, /false,\s*false/, 'both questions were dismissed');
    }),
    ...['link', 'window', 'sized', 'far', 'written', 'several'].map((way) =>
      check(`a new window that asks at once ("${way}") stops nobody, and the agent is told`, async (t) => {
        const r = await t.run(
          `await page.goto(${js(t.page('/opens'))}); await page.click('#${way}'); await sleep(2500); await page.click('#after', { timeout: ${PATIENCE_MS} })`,
        );
        await goesOn(t, r);
        // The page asks in the same step in which it opened the window. That has no tab in Vivaldi yet, which answers Cancel
        // by itself and shows nothing, also when a person clicks.
        const unseen = way === 'written' && t.kind === 'vivaldi';
        // One that the page writes itself has no address that could be opened again.
        const other = way === 'written' ? /stood still.*It was closed/ : /opened again/;
        const told = /Is order 12 yours\?/.test(r.told) || other.test(r.told) || cancelledEarly(t, r.told);
        t.is(told || unseen, 'the question, or what became of it', r.told);
      }),
    ),
    check(
      'ten scripts at once with such windows',
      async (t) => {
        const ways = ['link', 'window', 'far', 'window', 'link', 'sized', 'window', 'link', 'far', 'window'];
        const all = await Promise.all(
          ways.map((way) =>
            t.run(
              `await page.goto(${js(t.page('/opens'))}); await page.click('#${way}'); await sleep(4000); await page.click('#after', { timeout: ${PATIENCE_MS} }); return 'went on'`,
            ),
          ),
        );
        t.is(
          all.every((r) => /went on/.test(r.rest)),
          'all went on',
          all.map((r) => r.text),
        );
        const untold = all.filter(
          (r) => !/Is order 12 yours\?|opened again/.test(r.told) && !cancelledEarly(t, r.told),
        );
        t.is(
          untold.length === 0,
          'all were told',
          untold.map((r) => r.text),
        );
      },
      { alone: true },
    ),
  ],
});
