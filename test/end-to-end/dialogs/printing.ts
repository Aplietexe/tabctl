// print(), in every way a page can call it. Nothing reaches a printer, and the agent gets a PDF of that moment. Its
// words and pictures are read by a program that has nothing to do with the browser.
import { execFileSync } from 'node:child_process';
import { PATIENCE_MS } from '../../harness/patience.ts';
import type { Said } from '../support/agent.ts';
import { check, field, js, set } from '../support/checks.ts';
import { wordsOf } from '../support/pdf.ts';
import { AFTER, FILLER, goesOn, page, press } from '../support/site/kit.ts';

const pdfs = (r: Said) => r.files.filter((f) => f.endsWith('.pdf'));
const picturesIn = (file: string): number =>
  execFileSync('pdfimages', ['-list', file])
    .toString()
    .split('\n')
    .filter((l) => /^\s+\d/.test(l)).length;

export const printing = set('printing', {
  options: { atOnce: 4 },
  pages: {
    '/print': page(
      'Print',
      `${FILLER}${AFTER}<h2>Order 4711</h2><input id="note" aria-label="Note"><input id="pin" type="password" aria-label="Pin"><canvas id="c" width="120" height="60"></canvas>
       <button id="simple" onclick="print()">Print</button><button id="later" onclick="setTimeout(() => print(), 200)">Later</button>
       <button id="changes" onclick="const old = document.body.innerHTML; document.body.innerHTML = '<h1>Ticket of ' + K + '</h1>'; print(); document.body.innerHTML = old">Ticket</button>
       <script>const x = c.getContext('2d'); x.fillStyle = 'red'; x.fillRect(10, 10, 90, 40);
         addEventListener('beforeprint', () => tell('event', 'before')); addEventListener('afterprint', () => tell('event', 'after'));</script>`,
    ),
    '/frame-print': page(
      'Frame print',
      `${FILLER}${AFTER}<iframe id="f" srcdoc="<h1>Receipt in a frame</h1>"></iframe><button id="frame" onclick="f.contentWindow.print()">Receipt</button>
       <iframe id="m" sandbox="allow-same-origin allow-modals" srcdoc="<h1>Mail that runs no scripts</h1>"></iframe><button id="mail" onclick="m.contentWindow.print()">Mail</button>`,
    ),
    '/window-print': page(
      'Window print',
      `${FILLER}${AFTER}<button id="written" onclick="const w = window.open('', '_blank'); w.document.write('<h1>Written invoice</h1>'); w.document.close(); w.print(); w.close()">Written</button>
       <button id="loads" onclick="window.open('/prints-itself?k=' + K, '_blank')">Loads</button>`,
    ),
    '/prints-itself': page(
      'Prints itself',
      `<h2>Boarding pass</h2><script>addEventListener('load', () => setTimeout(() => { print(); close(); }))</script>`,
    ),
    '/prints-at-once': page(
      'Prints at once',
      `${FILLER}<h2>Printed while it loads</h2><script>print()</script>${AFTER}`,
    ),
  },
  checks: [
    ...(
      [
        ['/print', 'simple', /Order 4711/, 'a print button'],
        ['/print', 'later', /Order 4711/, 'a print a moment after the click'],
        ['/print', 'changes', /Ticket of/, 'a page that shows something else only while it prints'],
        ['/frame-print', 'frame', /Receipt in a frame/, 'a frame'],
        ['/frame-print', 'mail', /Mail that runs no scripts/, 'a frame that may run no scripts, as mails are shown'],
        ['/window-print', 'written', /Written invoice/, 'a new window that is written, printed and closed'],
        ['/window-print', 'loads', /Boarding pass/, 'a new window that prints and closes itself'],
      ] as const
    ).map(([path, id, words, what]) =>
      check(`${what}: the agent gets it as a PDF`, async (t) => {
        const code =
          path === '/window-print'
            ? `await page.goto(${js(t.page(path))});
               const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#${id}')]);
               if (!popup.isClosed()) await popup.waitForEvent('close', { timeout: ${PATIENCE_MS} });
               await page.click('#after', { timeout: ${PATIENCE_MS} })`
            : press(t, path, id);
        const r = await t.run(code);
        const [file, ...more] = pdfs(r);
        t.is(!!file, 'a PDF', r.text);
        t.is(!more.length, 'one for one print', r.text);
        if (file) t.has(wordsOf(file), words, 'with what was there at that moment');
        await goesOn(t, r);
      }),
    ),
    check('the PDF has what was typed and drawn, but no password, and the page hears both events', async (t) => {
      const pw = t.vault.fresh('a password on a printed page');
      const r =
        await t.run(`await page.goto(${js(t.page('/print'))}); await page.fill('#note', 'typed by hand'); await page.fill('#pin', ${js(pw)});
        await page.click('#simple'); await sleep(500)`);
      const filled = t.told('field').some((x) => field(x.data, 'value') === 'typed by hand');
      if (!filled) return t.is(false, 'the text arrived in the field', r.text);
      const [file] = pdfs(r);
      t.is(!!file, 'a PDF', r.text);
      if (!file) return;
      const words = wordsOf(file);
      t.has(words, /typed by hand/, 'what was typed');
      t.is(!words.includes(pw), 'not the password', words);
      t.is(picturesIn(file) > 0, 'the drawing', picturesIn(file));
      t.is(
        t
          .told('event')
          .map((x) => x.data)
          .join() === 'before,after',
        'beforeprint and afterprint',
        t.told('event'),
      );
    }),
    check('a page that prints while it loads does not stop there', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/prints-at-once'))}); await page.click('#after')`);
      t.is(pdfs(r).length === 1, 'a PDF', r.text);
      await goesOn(t, r);
    }),
    check('eight prints in one script: a PDF for each, or it says how many are missing', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/print'))}); for (let i = 0; i < 8; i++) { await page.click('#simple'); await sleep(150) }`,
      );
      const said = /(\d+) more|(\d+) (?:other|further)/.exec(r.told);
      t.is(pdfs(r).length + Number(said?.[1] ?? said?.[2] ?? 0) >= 8, 'eight', r.told);
    }),
  ],
});
