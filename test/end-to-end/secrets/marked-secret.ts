// secret(text) and secret(page). What is marked is in no answer and nowhere on the disk, whatever way it takes.
import type { Said } from '../support/agent.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply, type Hit } from '../support/site/server.ts';
import { allFiles, filesWith } from '../support/system.ts';
import { sleep, until } from '../support/wait.ts';

/** A page that shows a new key after a click, in every way a page can show something. */
const KEYS = page(
  'Keys',
  `${FILLER}<button id="new" onclick="make()">New key</button><button id="other" onclick="say('other done')">Other</button>
   <script>
     async function make() {
       const key = await post('/make').then((r) => r.text());
       out.textContent = 'Your key: ' + key;
       document.title = 'Key ' + key;
       history.replaceState(0, '', location.href + '&made=' + key);
       tell('made');
       post('/refuse', key);
       alert('Copy it now: ' + key);
       print();
       setTimeout(() => { throw new Error('failed with ' + key) });
     }
   </script>`,
);

/** The key that the page of this check will be given. */
const made = new Map<string, string>();
const key = (t: Test, what: string): string => {
  const k = t.vault.fresh(what, (r) => `sk-${r}`);
  made.set(t.k, k);
  return k;
};

/** What stands on a page and in no address or script. */
const shownTo = (hit: Hit): string => `${hit.query.get('of') ?? ''}-${hit.k}-key`;

export const markedSecret = set('marked-secret', {
  options: { atOnce: 3 },
  pages: {
    '/keys': KEYS,
    '/key': (hit) => page('Key', `${FILLER}<p id="shown">${shownTo(hit)}</p>`),
    // Each button has something come of it that an answer tells by itself.
    '/acts': (hit) =>
      page(
        'Acts',
        `${FILLER}<p id="shown">${shownTo(hit)}</p><a id="moves" href="#${shownTo(hit)}">Moves</a>
         <form method="post" action="/refuse" target="_blank"><input name="key" value="${shownTo(hit)}"><button id="sends">Sends</button></form>
         <button id="asks" onclick="fetch('/hangs?key=${shownTo(hit)}')">Asks</button>`,
      ),
    // As receipts do it: each prints in a window of its own, which closes then.
    '/prints': (hit) =>
      page(
        'Prints',
        `${FILLER}<script>const opens = (how) => window.open('/closes?how=' + how + '&of=${shownTo(hit)}&k=' + K)</script>
         <button id="now" onclick="opens('now')">Print</button><button id="after" onclick="opens('after')">Print too</button>`,
      ),
    '/closes': (hit) =>
      page(
        `Closes ${shownTo(hit)}`,
        `${FILLER}<p id="shown">${shownTo(hit)}</p>
         <script>onload = () => setTimeout(() => {
           const after = '${hit.query.get('how')}' === 'after';
           if (after) onafterprint = () => { tell('closes'); close() };
           print();
           if (!after) { tell('closes'); close() }
         }, 250)</script>`,
      ),
    '/shows': (hit) => page('Shows', `${FILLER}<p id="shown">Kept for you: ${hit.query.get('v') ?? ''}</p>`),
    // Its address, its title, a frame of another site and a file have the key.
    '/link': (hit) => {
      const key = hit.query.get('v') ?? '';
      const frame = `http://localhost:\${location.port}/shows?frame&v=${key}&k=\${K}`;
      return page(
        `Link ${key}`,
        `${FILLER}<a id="file" href="/file?v=${key}">File</a><a id="moves" href="#to-${key}">Moves</a>
         <script>document.body.append(Object.assign(document.createElement('iframe'), { src: \`${frame}\` }))</script>`,
      );
    },
  },
  routes: {
    '/file': (hit, res) => {
      res.setHeader('content-disposition', `attachment; filename="${hit.query.get('v')}.txt"`);
      reply(res, 200, 'a file', 'application/octet-stream');
    },
    '/make': (hit, res) => reply(res, 200, made.get(hit.k) ?? 'none'),
    '/pdf': (hit, res) => reply(res, 200, `%PDF-1.4\n% ${shownTo(hit)}\n%%EOF`, 'application/pdf'),
    '/hangs': async (_, res) => {
      await sleep(4_000);
      reply(res, 200, 'late');
    },
    '/refuse': (hit, res) => reply(res, 409, `the key ${hit.body.toString()} is new`),
  },
  checks: [
    check('secret(text) keeps it out of this answer, later ones and those of other agents', async (t) => {
      const text = t.vault.fresh('a text marked secret', (r) => `A secret "${r}" with quotes`);
      const show = `await page.goto(${js(t.page('/shows', { v: text }))}); return ['shown', await page.innerText('#shown'), await look(page), page.url()]`;
      const first = await t.run(`secret(${js(text)}); log('it is', ${js(text)}); ${show}`);
      t.has(first.rest, /shown/, 'the script ran');
      const later = await t.run(show);
      t.has(later.rest, /shown/, 'the next script ran');
      const other = await t.agent();
      const r = await other.ask({ code: `${show.replace('return', `log('note'); return`)}` });
      t.has(r.rest, /shown/, "another agent's script ran");
      const error = await other.ask({ code: `throw new Error(${js(text)})` });
      t.is(!error.ok, 'an error is one', error.text);
      const said = { 'its own': first, 'the next': later, 'another agent’s': r, 'an error’s': error };
      for (const [whose, x] of Object.entries(said)) t.is(!x.text.includes(text), `not in ${whose} answer`, x.text);
    }),
    check('secret(page) before a key appears: nothing about the page is told', async (t) => {
      const k = key(t, 'a key of a page marked secret');
      const r = await t.run(
        `await page.goto(${js(t.page('/keys'))}); secret(page); await page.click('#new'); await page.waitForURL(/&made=/); await sleep(1500); return 'clicked'`,
      );
      t.has(r.rest, /clicked/, 'the script ran');
      t.is(await t.heard('made'), 'the page had the key', r.text);
      const later = await t.run(`await page.click('#other'); await sleep(200)`, { tab: r.tab });
      t.is(!later.text.includes(k), 'nor in the next answer', later.text);
      const failed = await t.run(`await page.click('#missing', { timeout: 300 })`, { tab: r.tab });
      t.is(!failed.ok, 'an error is one', failed.text);
      const other = await t.agent();
      const listed = await other.ask({ code: `return tabs()` });
      t.is(listed.ok, 'the list of tabs', listed.text);
      // The page printed the key too.
      const pdfs = allFiles(t.bench.product.folder).filter((file) => file.endsWith('.pdf'));
      t.is(!pdfs.length, 'no print of it is kept', pdfs);
    }),
    check('secret(page): what the script returns arrives', async (t) => {
      // Not one of the vault's: here it is meant to be in an answer.
      const plain = `ok-${t.k}`;
      made.set(t.k, plain);
      const r =
        await t.run(`await page.goto(${js(t.page('/keys'))}); secret(page); await page.click('#new'); await page.waitForURL(/&made=/); await sleep(500);
        const text = await page.innerText('#out'); await page.close(); return text`);
      t.has(r.rest, new RegExp(`Your key: ${plain}`), 'the key');
      t.is(!r.told.includes(plain), 'but in no line of tabctl', r.told);
    }),
    check('secret(page): what the script has of the page is nowhere on disk, whatever way it takes', async (t) => {
      // Not the vault's: what a script returns may be in its answer.
      const text = (what: string) => `${what}-${t.k}-key`;
      const at = (what: string, path = '/key') => js(t.page(path, { of: what }));
      const go = (what: string) =>
        `secret(page); await page.goto(${at(what)}); const text = await page.innerText('#shown');`;
      const onDisk = (r: Said, what: string) => {
        const files = filesWith(t.bench.product.folder, (all) => all.includes(text(what)));
        t.is(!files.length, `${what}: in no file`, { files, answer: r.text.slice(0, 2000) });
      };
      const long = await t.run(`${go('long')} log(text + 'x'.repeat(11_000)); return text + 'y'.repeat(11_000)`);
      t.has(long.rest, new RegExp(text('long')), 'long: the answer has it');
      t.has(long.told, /whole is in no file/, 'long: it is cut, and says how to get the rest');
      onDisk(long, 'long');

      const thrown = await t.run(`${go('thrown')}\nthrow new TypeError('no such thing: ' + text)`);
      const aside = await t.run(`${go('aside')}\nvoid Promise.reject(new Error(text)); await sleep(100); return 1`);
      const gone = await t.run(`${go('gone')} await page.goto('https://nowhere.invalid/?' + encodeURIComponent(text))`);
      const why = /left out, because this script had a page marked secret/;
      t.has(thrown.told, /line 2[\s\S]*TypeError\. Its text is /, 'thrown: which kind, and where');
      t.has(gone.told, /Error of page\.goto\. Its text is /, 'gone: what was asked');
      for (const [what, r] of Object.entries({ thrown, aside, gone })) {
        t.has(r.told, why, `${what}: why there is no more`);
        t.is(!r.text.includes(text(what)), `${what}: not in the answer`, r.text);
        onDisk(r, what);
      }

      const pdf = await t.run(`secret(page); await page.goto(${at('pdf', '/pdf')}); return look(page)`);
      t.has(pdf.rest, /not saved as a file[\s\S]*give\(\)/, 'pdf: it says that there is no file, and how to get one');
      onDisk(pdf, 'pdf');
      const printed = await t.run(`${go('printed')} await page.evaluate(() => print()); return 'printed'`);
      t.has(printed.told, /printed\. It is marked secret, so no PDF was made/, 'printed: it says so');
      const bytes = await t.run(`${go('bytes')} return Buffer.from(text)`);
      onDisk(bytes, 'bytes');

      const { tab } = await t.run(`${go('other')} return 'shown'`);
      const through = await (
        await t.agent()
      ).ask({
        code: `return chrome('debugger.sendCommand', { tabId: ${js(tab)} }, 'Runtime.evaluate', { expression: 'shown.textContent' })`,
      });
      t.has(through.rest, new RegExp(text('other')), 'other: an agent that looks into it through the browser has it');
      onDisk(through, 'other');

      const window = await t.run(`${go('window')}
        const [w] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => void open(location.href + '&key=' + shown.textContent))]);
        await w.waitForSelector('#shown'); await w.evaluate(() => { document.title = shown.textContent }); await sleep(500); return 'opened'`);
      t.is(!window.text.includes(text('window')), 'window: not in the answer', window.text);
      t.has(
        window.told,
        /marked secret\)"\], \[|marked secret\)"\][\s\S]*marked secret\)"\]/,
        'window: it is marked too',
      );
      onDisk(window, 'window');
      const other = await (await t.agent()).ask({ code: `return [await tabs(), await chrome('tabs.query', {})]` });
      t.is(!other.text.includes(text('window')), 'window: nor in the lists that another agent gets', other.text);
    }),
    check('secret(page): nothing that an answer tells by itself says anything of it', async (t) => {
      const go = (what: string) => `await page.goto(${js(t.page('/acts', { of: what }))}); secret(page);`;
      const hides = (r: Said, what: string) => t.is(!r.text.includes(`${what}-${t.k}-key`), `${what}: hidden`, r.text);
      const does = {
        sends: `await page.click('#sends'); await sleep(700);`,
        moves: `await page.click('#moves');`,
        asks: `await page.click('#asks'); await page.innerText('#shown');`,
        // The one where it failed is shown otherwise, and the others are named.
        fails: `for (let i = 0; i < 3; i++) secret(await open(page.url())); await page.click('#moves'); throw new Error('here');`,
      };
      for (const [what, code] of Object.entries(does)) {
        const r = await t.run(`${go(what)} ${code}`);
        t.has(r.told, /marked secret\. Page details and errors hidden/, `${what}: it says so`);
        hides(r, what);
      }
      const { tab } = await t.run(`${go('closed')} await page.click('#moves');`);
      await t.run('await page.close()', { tab });
      const again = await t.run('return 1', { tab });
      t.has(again.told, /was closed by a script/, 'closed: it says so');
      hides(again, 'closed');
    }),
    check('secret(page): a window of it that prints and closes leaves no PDF', async (t) => {
      const r = await t.run(`secret(page); await page.goto(${js(t.page('/prints', { of: 'closing' }))});
        for (const how of ['#now', '#after']) {
          const [w] = await Promise.all([page.waitForEvent('popup'), page.click(how)]);
          if (!w.isClosed()) await w.waitForEvent('close');
        }
        return 'printed'`);
      t.has(r.rest, /printed/, 'the script ran');
      t.is(await t.heard('closes', 2), 'both windows printed', r.text);
      const { folder } = t.bench.product;
      const pdfs = allFiles(folder).filter((file) => file.endsWith('.pdf'));
      t.is(!pdfs.length, 'no print of them is kept', { pdfs, answer: r.text });
      const says = (text: string) => text.includes(`closing-${t.k}-key`);
      t.is(!says(r.text) && !filesWith(folder, says).length, 'and nothing of them is told or saved', r.text);
    }),
    check('secret(page): what the browser says without naming a tab has only the site of it', async (t) => {
      const [own, theirs, later] = ['own', 'theirs', 'later'].map((what) =>
        t.vault.fresh(`the key in the tab: ${what}`),
      );
      const go = (v = '') => `secret(page); await page.goto(${js(t.page('/link', { v }))});`;
      const mine = await t.witness.open(t.page('/shows', { v: 'of the person' }));
      const tab = await t.witness.open(t.page('/shows', { v: 'before' }));
      const ran = await t.run(
        `${go(own)} const [d] = await Promise.all([page.waitForEvent('download'), page.click('#file')]); await d.path(); await page.click('#moves'); return 'done'`,
      );
      t.has(ran.rest, /done/, 'the script ran');
      t.is((await t.run(`${go(theirs)} return 'done'`, { tab: `here/chrome:${tab}` })).ok, 'and the other');
      // The person goes on there, when no script has it.
      await t.witness.browser(
        `chrome.tabs.update(${tab}, { url: ${js(t.page('/link', { v: later ?? '' }))} }).then(() => 0)`,
      );
      await until(
        'the page of the person',
        async () => (await t.witness.tab(tab))?.title.includes(later ?? '') === true,
      );
      const other = await t.agent();
      const ask = (which: string): Promise<Said> =>
        other.ask({ code: `const all = ${which}; return JSON.stringify(all, null, 1)` });
      const open = await ask(`await chrome('debugger.getTargets')`);
      t.hasNot(open.text, /Pw-/, 'while they are open: what the debugger could connect to');
      await t.run('await page.close()', { tab: ran.tab });
      await t.witness.browser(`chrome.tabs.remove([${tab}, ${mine}]).then(() => 0)`);
      const says = {
        'the history': await ask(`await chrome('history.search', { text: ${js(t.k)}, maxResults: 100 })`),
        'closed tabs': await ask(`await chrome('sessions.getRecentlyClosed', { maxResults: 10 })`),
        'the downloads': await ask(
          `(await chrome('downloads.search', {})).filter((one) => /${t.k}/.test(one.referrer) || one.secret)`,
        ),
        'most visited': await ask(`await chrome('topSites.get')`),
      };
      for (const [what, { text }] of Object.entries(says)) t.hasNot(text, /Pw-/, `${what}: no key`);
      for (const what of ['the history', 'closed tabs'] as const) {
        t.has(says[what].rest, /secret.*: true,\s*.*url.*127\.0\.0\.1:\d+\//, `${what}: the site`);
        t.has(says[what].rest, /v=of(%20|\+)the(%20|\+)person/, `${what}: that of the person is as it was`);
      }
      const listed = await ask(`[await tabs(), await chrome('tabs.query', {})]`);
      t.hasNot(listed.text, /Pw-/, 'nor in the lists of tabs');
    }),
    check('it stays marked when the tab goes to another page', async (t) => {
      const k = key(t, 'a key after the tab moved on');
      const r = await t.run(
        `await page.goto(${js(t.page('/shows', { v: 'nothing' }))}); secret(page); return 'marked'`,
      );
      const next = await t.run(
        `await page.goto(${js(t.page('/keys'))}); await page.click('#new'); await page.waitForURL(/&made=/); await sleep(1500); return 'clicked'`,
        { tab: r.tab },
      );
      t.has(next.rest, /clicked/, 'the script ran');
      t.is((await t.heard('made')) && !next.text.includes(k), 'nothing of the key', next.text);
    }),
  ],
});
