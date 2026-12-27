// Every way for a typed password into an answer, an error, a job or a file. After every other set all answers and
// files are searched too, also for a password packed as JSON, an address or base64.
import { readFileSync } from 'node:fs';
import { IS_SLOW } from '../../harness/patience.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { sleep, until } from '../support/wait.ts';

const form = `${FILLER}<label>Password <input id="secret" type="password" name="pw"></label>`;

const SENDS = `<form action="/welcome" method="post" oninput="echo.textContent = secret.value"><input name="k" type="hidden" id="kk">${form}<p id="echo"></p></form>`;

/** Letters that look different in JSON, in an address and in a page. */
const ODD = (r: string) => `p"ä\\<&> '+/=%${r}`;

/** No piece of the password either, as when a long answer is cut in the middle of it. */
function pieces(t: Test, text: string, secret: string, what: string): void {
  const found = Array.from({ length: secret.length - 7 }, (_, i) => secret.slice(i, i + 8)).filter((p) =>
    text.includes(p),
  );
  t.is(found.length === 0, what, found);
}

const filled = (t: Test, path: string, secret: string) =>
  `await page.goto(${js(t.page(path))}); await page.fill('#secret', ${js(secret)});`;

export const passwords = set('passwords', {
  options: { atOnce: 3 },
  pages: {
    '/form': page('Form', form),
    // Sends itself off while the last letter is still being typed.
    '/hasty': page(
      'Hasty',
      `<form action="/welcome" method="post"><input name="k" type="hidden" id="kk">${form}</form>
       <script>kk.value = K; secret.oninput = () => { if (secret.value.length >= 15) secret.form.submit() }</script>`,
    ),
    '/welcome': (hit) => {
      const typed = new URLSearchParams(hit.body.toString()).get('pw') ?? '';
      return page('Welcome', `${FILLER}<p id="typed">Your password is ${typed}</p>`);
    },
    '/echo': page(
      'Echo',
      `${form}<button id="all" onclick="all()">Show it everywhere</button><button id="ask" onclick="alert(secret.value)">Ask</button>
       <button id="send" onclick="post('/no', secret.value).then((r) => r.text())">Send</button>
       <script>
         function all() {
           const p = secret.value;
           document.title = 'Title ' + p;
           history.replaceState(0, '', '?k=' + K + '&typed=' + encodeURIComponent(p));
           out.textContent = [p, JSON.stringify({ p }), encodeURIComponent(p), JSON.stringify(JSON.stringify(p))].join(' and ');
           out.title = p; out.setAttribute('aria-label', 'Label ' + p);
           console.log('typed', p);
         }
       </script>`,
    ),
    '/prefilled': (hit) =>
      page(
        'Prefilled',
        `${FILLER}<label>Key <input id="secret" type="password" value="${hit.query.get('v') ?? ''}"></label>`,
      ),
    '/hidden-form': page(
      'Outer',
      `${FILLER}<div id="host"></div><iframe id="frame" width="400" height="200"></iframe><script>
         host.attachShadow({ mode: 'closed' }).innerHTML = '<label>Closed <input id="closed" type="password"></label>';
         frame.src = location.href.replace('127.0.0.1', 'localhost').replace('/hidden-form', '/form');</script>`,
    ),
    // Code of the page itself reaches both.
    '/around': (hit) =>
      page(
        'Around',
        `${FILLER}<iframe src="/form?k=${hit.k}"></iframe><div id="host"></div><script>
           const part = host.attachShadow({ mode: 'closed' }); part.innerHTML = '<input id="secret" type="password">';</script>`,
      ),
    '/beside': page(
      'Beside',
      `${FILLER}<iframe id="other"></iframe><div id="host"></div><script>
         const part = host.attachShadow({ mode: 'closed' }); part.innerHTML = '<input id="secret" type="password">';
         other.src = location.href.replace('127.0.0.1', 'localhost').replace('/beside', '/hangs')</script>`,
    ),
    '/hangs': page(
      'Hangs',
      `<script>setTimeout(() => { for (const end = Date.now() + 15_000; Date.now() < end;); }, 500)</script>`,
    ),
    // Every key takes a while, and one field takes nothing.
    '/stubborn': page(
      'Stubborn',
      `${form}<label>Off <input id="off" type="password" disabled></label>
       <script>secret.onkeydown = () => { for (const end = Date.now() + 300; Date.now() < end;); }</script>`,
    ),
    // Its document is opened and written anew, as some old scripts do. That takes all listeners off.
    '/rewritten': page(
      'Rewritten',
      `${form}<script>const anew = () => { document.open(); document.write(${js(SENDS)}); document.close(); kk.value = K }</script>`,
    ),
    '/sends': page('Sends', `${SENDS}<script>kk.value = K</script>`),
    '/account': (hit) => page('Account', `${FILLER}<p id="shown">Kept for you: ${hit.query.get('v') ?? ''}</p>`),
  },
  routes: { '/no': (hit, res) => reply(res, 422, `not good: ${hit.body.toString()}`) },
  checks: [
    check(
      'however it is typed, the agent sees at most its length',
      async (t) => {
        const ways = [
          `await page.fill('#secret', PW)`,
          `await page.locator('#secret').pressSequentially(PW)`,
          `await page.click('#secret'); await page.keyboard.type(PW)`,
          `await page.click('#secret'); await page.keyboard.insertText(PW)`,
          `await page.evaluate((p) => { secret.value = p }, PW)`,
        ];
        const runs = ways.map(async (way) => {
          const pw = t.vault.fresh('a typed password');
          // In Vivaldi all tabs share one keyboard, so many who type at once take turns.
          const code = `const PW = ${js(pw)}; page.setDefaultTimeout(60_000); await page.goto(${js(t.page('/form'))}); ${way};
          const same = await page.evaluate((p) => secret.value === p, PW);
          return [same ? 'typed well' : 'typed badly', await look(page), await page.inputValue('#secret'),
            await page.evaluate(() => ({ value: secret.value, all: document.body.innerHTML }))]`;
          const r = await t.end(await t.run(code));
          t.has(r.rest, /typed well/, `${way}: it was typed`);
          const again = await t.run(`return [await look(page), await page.inputValue('#secret')]`, { tab: r.tab });
          t.has(again.rest, /Password/, 'the next script sees the field');
        });
        await Promise.all(runs);
      },
      { within: 120_000 },
    ),
    check('one that could not be typed is in no error and no line of the script', async (t) => {
      const ways: ((pw: string) => string)[] = [
        (pw) => `const PW = ${js(pw)}; await page.locator('#secret').pressSequentially(PW, { timeout: 900 })`,
        (pw) => `await page.fill('#off', ${js(pw)}, { timeout: 300 })`,
        (pw) => `await page.locator('#gone').fill(${js(pw)}, { timeout: 300 })`,
        (pw) => `await page.click('#gone', { timeout: 300 }); await page.fill('#secret', ${js(pw)})`,
        (pw) =>
          `await page.click('#gone', { timeout: 300 }); await Promise.all([page.locator('#secret').fill(${js(pw)}), page.fill('#user', 'Ada')])`,
        (pw) => `await page.press('#secret', ${js(pw)})`,
        (pw) => `await page.fill('#off', ${js(pw)}, { timeout: 300 }).catch((e) => { log(e.stack); throw e })`,
      ];
      const runs = ways.map(async (way) => {
        const pw = t.vault.fresh('a password that could not be typed');
        const r = await t.run(`await page.goto(${js(t.page('/stubborn'))});\n${way(pw)}`);
        const what = way('PW');
        t.is(!r.ok, `${what}: it failed`, r.text);
        t.has(r.text, new RegExp(`hidden, ${pw.length} characters`), `${what}: its length`);
        pieces(t, r.text, pw, `${what}: no part of it`);
      });
      await Promise.all(runs);
    }),
    check('one in a document that the page wrote anew', async (t) => {
      const pw = t.vault.fresh('a password in a page written anew');
      const r = await t.run(`await page.goto(${js(t.page('/rewritten'))});
        await page.fill('#secret', 'some-thing'); await page.evaluate(() => anew()); await page.fill('#secret', ${js(pw)});
        log('it shows', await page.innerText('#echo')); await page.evaluate(() => secret.form.submit()); await page.waitForURL(/welcome/); return page.innerText('#typed')`);
      t.has(r.rest, /it shows \(hidden, 15 characters\)/, 'as text, at once');
      t.has(r.rest, /Your password is/, 'the next page');
    }),
    check('one that no key put there, however soon the page is busy or gone', async (t) => {
      const other = js(t.page('/account', { v: 'nothing' }));
      const set = 'await page.evaluate((p) => { secret.value = p;';
      const reached = (where: string) =>
        `const had = await page.evaluate((p) => { const field = ${where}.querySelector('#secret'); field.value = p; return field.value }, PW);
         await page.evaluate(() => { ${where}.querySelector('#secret').value = '' }); return ['it is', had]`;
      const ways: Readonly<Record<string, readonly [path: string, code: string]>> = {
        'a frame of its own site': ['/around', reached('frames[0].document')],
        'a closed part': ['/around', reached('part')],
        'a closed part of a busy page': [
          '/around',
          `const had = await page.evaluate((p) => { part.querySelector('#secret').value = p;
             setTimeout(() => { for (const end = Date.now() + 3000; Date.now() < end;); }); return p }, PW);
           await page.evaluate(() => { part.querySelector('#secret').value = '' }); return ['it is', had]`,
        ],
        'a closed part of a page that a script has made': [
          '/form',
          `const mine = await context.newPage();
           await mine.setContent('<div id="host"></div><script>part = host.attachShadow({ mode: "closed" }); part.innerHTML = "<input id=secret type=password>"</script>');
           ${reached('part').replaceAll('page.', 'mine.')}`,
        ],
        busy: [
          '/form',
          `${set} setTimeout(() => { for (const end = Date.now() + 3000; Date.now() < end;); }) }, PW); return ['it is', PW]`,
        ],
        noted: ['/form', `${set} }, PW); log('it is', await page.inputValue('#secret')); await page.goto(${other})`],
        sent: [
          '/sends',
          `${set} secret.form.submit() }, PW); await page.waitForURL(/welcome/); return ['it is', await page.innerText('#typed')]`,
        ],
        server: [
          '/prefilled',
          `const had = await page.inputValue('#secret'); await page.goto(${other}); return ['it is', had]`,
        ],
        // Playwright's errors say what the element looks like.
        'server, in an error': [
          '/prefilled',
          `await page.locator('body, #secret').innerText().catch((error) => log('it is', error.message)); await page.goto(${other})`,
        ],
      };
      const runs = Object.entries(ways).map(async ([what, [path, code]]) => {
        const pw = t.vault.fresh(`a password that no key put there: ${what}`);
        const isServers = what.startsWith('server');
        const start = isServers ? '' : `const PW = ${js(pw)};`;
        const r = await t.run(`${start} await page.goto(${js(t.page(path, { v: isServers ? pw : '' }))}); ${code}`);
        // With delayed replies Playwright's error can lose the whole value after a second.
        const expected =
          IS_SLOW && what === 'server, in an error'
            ? /it is[^]*\((hidden, 15 characters|held back: the page did not answer)\)/
            : /it is[^]*\(hidden, 15 characters\)/;
        t.has(r.rest, expected, `${what}: only its length`);
        t.hasNot(r.text, /Pw-/, `${what}: nothing of it`);
      });
      await Promise.all(runs);
    }),
    check('a frame of another site that hangs keeps no call waiting for what the page has closed', async (t) => {
      const pw = t.vault.fresh('a password beside a frame that hangs');
      const r = await t.run(`await page.goto(${js(t.page('/beside'))}); await sleep(1500);
        const began = Date.now(); const had = await page.evaluate((p) => { part.querySelector('#secret').value = p; return p }, ${js(pw)});
        return ['took ' + (Date.now() - began < 5000 ? 'a moment' : 'long'), had]`);
      t.has(r.rest, /took a moment/, 'it goes on');
      t.has(r.rest, /\(hidden, 15 characters\)/, 'and the password is known');
    }),
    check(
      'a page that hangs: its script goes on or hears why not, and the answer says what is not known',
      async (t) => {
        const go = `await page.goto(${js(t.page('/form'))});`;
        const hang = (ms: number): string => `for (const end = Date.now() + ${ms}; Date.now() < end;);`;
        // Only after the call: the fields are read behind it, and on a busy computer that would wait for the end of this.
        const later = `addEventListener('mousemove', () => { ${hang(12_000)} }, { once: true })`;
        const [atEnd, after] = await Promise.all([
          t.run(`${go} await page.evaluate(() => { ${later} });
            page.mouse.move(40, 40).catch(() => {});
            await sleep(3000);
            return 'the end'`),
          (async () => {
            const pw = t.vault.fresh('a password in a page that hangs from then on');
            const code = `const had = await page.evaluate((p) => { secret.value = p; setTimeout(() => { ${hang(16_000)} }); return p }, ${js(pw)}); return had`;
            return t.run(`${go}\n${code}`);
          })(),
        ]);
        t.has(atEnd.rest, /the end/, 'at the end: the answer is there');
        t.has(atEnd.told, /did not answer at the end/, 'at the end: it says so');
        t.is(!after.ok, 'after a call: it fails', after.text);
        t.has(after.text, /did not answer for 10 s after this/, 'after a call: it says why');
      },
    ),
    check('a page shows it as text, in its title, its address and its console', async (t) => {
      const pw = t.vault.fresh('a password the page repeats', ODD);
      const code = `const heard = []; page.on('console', (m) => heard.push(m.text()));
        ${filled(t, '/echo', pw)} await page.click('#all'); await sleep(300);
        log('note ' + (await page.innerText('#out')));
        return [heard, await page.title(), page.url(), await look(page), await tabs(), await page.innerText('#out')]`;
      const r = await t.run(code);
      t.has(r.rest, /and/, 'the page repeated it');
      const seen = t.told('field').at(-1)?.data;
      t.is(JSON.stringify(seen).includes(JSON.stringify(pw).slice(1, -1)), 'the page had it', seen);
      await t.run(`return [await look(page), await page.title(), page.url()]`, { tab: r.tab });
      const other = await t.agent();
      await other.ask({ code: `return [await tabs(), await chrome('tabs.query', {})]` });
    }),
    check('the page leaves while the last letter is typed, and the next one shows it', async (t) => {
      const pw = t.vault.fresh('a password sent off at once', (r) => `Pw-${r}`);
      const code = `await page.goto(${js(t.page('/hasty'))}); await page.click('#secret'); await page.keyboard.type(${js(pw)});
        await page.waitForURL(/welcome/); return [await page.innerText('#typed'), await look(page)]`;
      const r = await t.run(code);
      t.has(r.rest, /Your password is/, 'the next page');
      t.is(
        t.hits('/welcome').some((h) => h.body.toString().includes(pw)),
        'the server got it',
        r.text,
      );
    }),
    check('in questions, refusals and errors', async (t) => {
      const pw = t.vault.fresh('a password in messages');
      const asked = await t.run(
        `${filled(t, '/echo', pw)} await page.click('#ask'); await page.click('#send'); await sleep(500)`,
      );
      t.is(t.hits('/no').length === 1, 'the server refused', asked.text);
      t.has(asked.told, /\b422\b/, 'the refusal is told');
      const failed = t.vault.fresh('a password in an error');
      const r = await t.run(
        `${filled(t, '/echo', failed)} throw new Error('wrong: ' + await page.inputValue('#secret'))`,
      );
      t.has(r.text, /wrong: /, 'the error');
      const line = t.vault.fresh('a password in the line that failed');
      const late = await t.run(
        `await page.goto(${js(t.page('/form'))}); await page.fill('#secret', ${js(line)}); await page.click('#missing', { timeout: 300 })`,
      );
      t.is(!late.ok, 'the script failed', late.text);
      const place = t.vault.fresh('a password used to look for something');
      const miss = await t.run(
        `${filled(t, '/form', place)} await page.getByText(${js(place)}).click({ timeout: 300 })`,
      );
      t.is(!miss.ok, 'the script failed', miss.text);
    }),
    check('in an answer too long to send, and its file', async (t) => {
      const pw = t.vault.fresh('a password in a long answer', (r) => `Long-${r}-${r}`);
      const r = await t.run(
        `${filled(t, '/form', pw)} return 'start ' + Array(3000).fill(await page.inputValue('#secret')).join(' ')`,
      );
      const [file] = r.files;
      t.is(!!file, 'it names a file, or fits', r.text.slice(0, 600));
      pieces(t, r.text, pw, 'the answer has no part of it');
      if (file) pieces(t, readFileSync(file, 'utf8'), pw, 'the file has no part of it');
    }),
    check('in frames of another site and in closed parts', async (t) => {
      const [inFrame, inClosed] = [
        t.vault.fresh('a password in a frame'),
        t.vault.fresh('a password in a closed part'),
      ];
      const code = `await page.goto(${js(t.page('/hidden-form'))});
        await page.frameLocator('#frame').getByLabel('Password').fill(${js(inFrame)});
        const closed = /textbox "Closed" (\\w+)/.exec(await look(page))?.[1];
        await page.locator('aria-ref=' + closed).fill(${js(inClosed)}); return look(page)`;
      const r = await t.run(code);
      t.has(r.rest, /Closed/, 'both are seen');
      t.is(!r.text.includes(inClosed), 'nor the one in the closed part', r.text);
      const typed = t.told('field').map((x) => x.data);
      t.is(JSON.stringify(typed).includes(inFrame), 'the frame got it', typed);
      const [, length] = /textbox "Closed" [^\n]*?(\d+) char/.exec(r.rest) ?? [];
      t.is(length === undefined || Number(length) === inClosed.length, 'at most its length', length);
      await t.run(`return look(page)`, { tab: r.tab });
    }),
    check('one that was in the field already, from the server', async (t) => {
      const pw = t.vault.fresh('a password from the server');
      const r = await t.run(`await page.goto(${js(t.page('/prefilled', { v: pw }))});
        return ['value ' + await page.inputValue('#secret'), await look(page)]`);
      t.has(r.rest, /value/, 'the script ran');
    }),
    check(
      'one that the person types with real keys in a tab an agent reads',
      async (t) => {
        const { display } = t.bench;
        if (!display) return;
        const pw = t.vault.fresh('a password the person typed', (r) => `mine${r}`);
        const id = await t.witness.open(t.page('/echo'));
        const tab = (await t.run(`return (await tabs()).find((x) => x.url.includes(${js(t.k)}))?.id`)).rest.trim();
        await t.run(`return look(page)`, { tab });
        await t.witness.page(id, `secret.focus()`);
        await display.xdotool('type', '--delay', '30', pw);
        await until('the letters', () => t.told('field').some((x) => JSON.stringify(x.data).includes(pw)));
        const r = await t.run(`await page.click('#all'); return [await look(page), await page.inputValue('#secret')]`, {
          tab,
        });
        t.has(r.rest, /and/, 'the page repeated it');
        await t.witness.browser(`chrome.tabs.remove(${id})`);
      },
      { alone: true },
    ),
    check('one typed in one tab and shown in another, to another agent', async (t) => {
      const pw = t.vault.fresh('a password shown elsewhere');
      await t.run(`${filled(t, '/form', pw)}`);
      const other = await t.agent();
      const r = await other.ask({
        code: `await page.goto(${js(t.page('/account', { v: pw }))}); return page.innerText('#shown')`,
      });
      t.has(r.rest, /Kept for you/, 'the other page');
    }),
    check('a short one is taken out of what is said about its tab, and nowhere else', async (t) => {
      for (const short of ['ox7', '4711']) {
        const r = await t.run(
          `${filled(t, '/echo', short)} await page.click('#all'); return ['here', await page.innerText('#out'), await look(page)]`,
        );
        t.has(r.rest, /here/, 'the script ran');
        t.is(
          !r.rest.replaceAll(/k=\w+/g, '').includes(short),
          `${short} is not in the answer about its own tab`,
          r.text,
        );
        // Another script never typed it, and may not know that it is one.
        const lists = await (
          await t.agent()
        ).ask({
          code: `return [await tabs(), await chrome('tabs.query', {})].map((all) => all.filter((tab) => tab.id === ${js(r.tab)}))`,
        });
        const [, , ...about] = lists.rest.replaceAll(/k=\w+/g, '').split('"title":');
        t.is(about.length > 0 && !about.join().includes(short), `${short}: nor in the lists of tabs`, lists.text);
        const other = await t.run(
          `await page.goto(${js(t.page('/account', { v: `${short} apples` }))}); return page.innerText('#shown')`,
        );
        t.has(other.rest, new RegExp(`${short} apples`), 'as a word on another page it stays');
      }
    }),
    check('in bytes that a script returns: the file is without it, and the answer says so', async (t) => {
      const [pw, marked] = [
        t.vault.fresh('a password in bytes', (r) => `Bytes-é-${r}`),
        t.vault.fresh('a marked text in bytes', (r) => `Key ${r}`),
      ];
      const r = await t.run(
        `${filled(t, '/form', pw)} secret(${js(marked)});
         return [Buffer.from('typed: ' + await page.inputValue('#secret') + ' and ' + ${js(marked)}), Buffer.from('an apple'), Buffer.from([0xff, 0x00, 0x61])]`,
      );
      const texts = r.files.map((file) => readFileSync(file).toString('latin1'));
      const right = ['typed: (hidden, 20 characters) and (hidden, 16 characters)', 'an apple', '\xff\x00a'];
      t.is(js(texts.toSorted()) === js(right.toSorted()), 'only the text with them has changed', {
        texts,
        answer: r.text,
      });
      t.is([...r.told.matchAll(/the file is not the original/g)].length === 1, 'it says which one is not', r.told);
    }),
    check(
      'while a script still runs, and in its saved job',
      async (t) => {
        const pw = t.vault.fresh('a password in a job that runs');
        const found = new Set<string>();
        let going = true;
        const looks = (async () => {
          for (; going; await sleep(100)) for (const f of t.vault.onDisk(t.bench.product.folder)) found.add(f);
        })();
        const r =
          await t.run(`${filled(t, '/form', pw)} for (let i = 0; i < 54; i++) { log('note', i, await page.inputValue('#secret')); await sleep(1000) }
        return { end: 'reached', typed: await page.inputValue('#secret') }`);
        t.has(r.told, /job-/, 'what there is so far');
        t.has(r.text, /note 3/, 'its notes');
        const other = await t.agent();
        const end = await t.end(r, other);
        t.has(end.rest, /reached/, 'the end');
        going = false;
        await looks;
        t.is(found.size === 0, 'at no moment on disk', [...found]);
      },
      { within: 90_000 },
    ),
  ],
});
