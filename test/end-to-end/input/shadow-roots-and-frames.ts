// Parts of a page that are closed to scripts, frames of other sites, frames that another extension puts in, and boxes
// that tell people from programs. Such a box is made here. The real ones are outside our control.
import { PATIENCE_MS } from '../../harness/patience.ts';
import { check, field, js, set } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { until } from '../support/wait.ts';

/**
 * A box as sites use it to tell people from programs: in a closed part of a frame of another site. It wants a real pointer
 * first, and the page around it wants to have heard that one came.
 */
const BOX = page(
  'Box',
  `<div id="host"></div><script>
     const root = host.attachShadow({ mode: 'closed' });
     root.innerHTML = '<label><input type="checkbox" id="human"> Verify you are human</label>';
     let moves = 0;
     addEventListener('pointermove', (e) => { if (e.isTrusted) moves++ }, true);
     root.getElementById('human').addEventListener('click', (e) => {
       const right = e.isTrusted && moves > 0 && e.screenX >= 0 && e.detail === 1;
       if (!right) return e.preventDefault();
       tell('human', { moves });
       parent.postMessage('human', '*');
     });
   </script>`,
);

export const shadowRootsAndFrames = set('shadow-roots-and-frames', {
  options: { atOnce: 3 },
  pages: {
    '/box': BOX,
    '/guarded': page(
      'Guarded',
      `${FILLER}<iframe id="box" width="320" height="90"></iframe><p id="inside" hidden>You are in</p><script>
         box.src = location.href.replace('127.0.0.1', 'localhost').replace('/guarded', '/box');
         let came = false; box.addEventListener('mouseover', (e) => { came = e.isTrusted });
         addEventListener('message', (e) => { if (e.data === 'human') inside.hidden = !came })</script>`,
    ),
    '/closed': page(
      'Closed',
      `${FILLER}<div id="outer"></div><script>
         const a = outer.attachShadow({ mode: 'closed' });
         a.innerHTML = '<label>First name <input id="first"></label><button id="one">Outer button</button><div id="inner"></div>';
         a.getElementById('one').onclick = (e) => tell('closed', 'outer ' + e.isTrusted + ' ' + a.getElementById('first').value);
         const b = a.getElementById('inner').attachShadow({ mode: 'closed' });
         b.innerHTML = '<select aria-label="Size"><option>Small</option><option>Large</option></select><button id="two">Inner button</button><p>Only in the closed part</p>';
         b.getElementById('two').onclick = (e) => tell('closed', 'inner ' + e.isTrusted + ' ' + b.querySelector('select').value);</script>`,
    ),
    '/nested': page(
      'Nested',
      `${FILLER}<iframe width="500" height="260" id="middle"></iframe><script>
         middle.src = location.href.replace('127.0.0.1', 'localhost').replace('/nested', '/middle')</script>`,
    ),
    '/middle': page(
      'Middle',
      `<div id="host"></div><script>
         const f = document.createElement('iframe'); f.width = 400; f.height = 180;
         f.src = location.href.replace('localhost', '127.0.0.1').replace('/middle', '/deepest');
         host.attachShadow({ mode: 'closed' }).append(f);</script>`,
    ),
    '/deepest': page(
      'Deepest',
      `<label>Deep field <input id="deep"></label><button id="send" onclick="tell('deep', deep.value)">Send it</button>`,
    ),
  },
  checks: [
    check('a closed part: seen, filled in and clicked', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/closed'))}); const seen = await look(page);
        const ref = (what) => page.locator('aria-ref=' + new RegExp(what + '[^\\\\n]*? ((?:f\\\\d+)?e\\\\d+)').exec(seen)[1]);
        await ref('First name').fill('Ada'); await ref('Outer button').click();
        await ref('Size').selectOption('Large'); await ref('Inner button').click(); return seen`);
      t.has(r.rest, /Only in the closed part/, 'its text');
      const got = t.told('closed').map((x) => x.data);
      t.is(got.includes('outer true Ada') && got.includes('inner true Large'), 'both parts got what was done', {
        got,
        text: r.text,
      });
    }),
    check('a frame in a closed part of a frame of another site', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/nested'))}); await sleep(500); const seen = await look(page);
        const ref = (what) => page.locator('aria-ref=' + new RegExp(what + '[^\\\\n]*? ((?:f\\\\d+)?e\\\\d+)').exec(seen)[1]);
        await ref('Deep field').fill('down here'); await ref('Send it').click(); return seen`);
      t.is(t.told('deep')[0]?.data === 'down here', 'it arrived', { told: t.told('deep'), text: r.text });
    }),
    check('a "Verify you are human" box takes the click', async (t) => {
      const r =
        await t.run(`await page.goto(${js(t.page('/guarded'))}); await sleep(500); const seen = await look(page);
        await page.locator('aria-ref=' + /Verify you are human[^\\n]*? ((?:f\\d+)?e\\d+)/.exec(seen)[1]).click(); await sleep(300);
        return 'shown: ' + await page.locator('#inside').isVisible()`);
      t.has(r.rest, /shown: true/, 'the page goes on');
      t.is(Number(field(t.told('human')[0]?.data, 'moves')) > 0, 'after a real pointer', r.text);
    }),
    check('a frame that another extension adds does not cut the connection', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/password', { frame: 1 }))}); await sleep(1000); await page.click('#show'); return 'first'`,
      );
      t.has(r.rest, /first/, 'one that was there from the start');
      // The other one adds it as soon as a password field is used.
      const pw = t.vault.fresh('a password beside another extension');
      const s =
        await t.run(`await page.goto(${js(t.page('/password'))}); await page.click('#secret'); await page.keyboard.type(${js(pw)}); await sleep(1000);
        await page.click('#echo'); return 'second'`);
      t.has(s.rest, /second/, 'one that comes while the script works');
      t.is(t.told('says').length === 1, 'the click after it arrived', s.text);
      const again = await t.run(`await page.click('#show'); return 'third'`, { tab: s.tab });
      t.has(again.rest, /third/, 'and the next script works too');
    }),
    check('another extension gets its frame back in a personal tab without reloading the page', async (t) => {
      const id = await t.witness.open(t.page('/plain', { frame: 1 }));
      const popup = (query = '') =>
        t.witness.browser(
          `chrome.runtime.getContexts({tabIds:[${id}]}).then(list => list.some(c => c.documentUrl.endsWith('/frame.html${query}')))`,
        );
      await until('the other extension to open its frame', popup);
      const running = t.run(
        `const p = (await tabs()).find((x) => x.url.includes(${js(t.k)})); const mine = await tab(p.id); await mine.click('#count');
         await mine.waitForFunction(() => window.goOn, null, { timeout: ${PATIENCE_MS} }); return mine.innerText('#out')`,
      );
      await t.site.untilTold(t.k, 'says');
      t.is(!(await popup()), 'the frame stays blank while the script works');
      await t.witness.page(id, 'window.goOn = true');
      const r = await running;
      t.has(r.rest, /^1$/m, 'the click arrived');
      t.is(t.told('says').length === 1, 'once', t.told('says'));
      await until('the other extension to have its frame back', popup);
      const again = await t.run(`await page.click('#count'); return page.innerText('#out')`, {
        tab: `here/chrome:${id}`,
      });
      t.is(again.ok && /^2$/m.test(again.rest), 'the page kept its state and the next script works', again.text);
      await until('the frame to come back again', popup);
      const person = await t.witness.into(id);
      try {
        const box = await person.evaluate("document.getElementById('others-frame').getBoundingClientRect().toJSON()");
        const x = Number(field(box, 'left')) + 10;
        const y = Number(field(box, 'top')) + 10;
        await until('the button in the restored frame to submit its form', async () => {
          if (await popup('?used=yes')) return true;
          for (const type of ['mousePressed', 'mouseReleased'] as const)
            await person.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
          return false;
        });
      } finally {
        await person.leave();
      }
      await t.witness.browser(`chrome.tabs.remove(${id})`);
    }),
  ],
});
