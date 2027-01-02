// Agents work in the background. Nothing comes to the front and the person's page keeps the focus, not even for a
// moment. That page and another extension write down each time.
import { check, js, set, type Test } from '../support/checks.ts';
import { SOON_MS } from '../../harness/patience.ts';
import { page } from '../support/site/kit.ts';
import { happens, until } from '../support/wait.ts';

/** What its page opens itself, the browser shows as the tab in front. */
const POPUP = `const [q] = await Promise.all([p.waitForEvent('popup'), p.click('#link')]);
  await q.click('#count'); await q.close();`;
const work = (t: Test, n: number, popup = POPUP) => `
  const p = await open(${js(t.page('/opens', { n }))});
  await p.click('#field'); await p.keyboard.type('some text'); await p.fill('#field', 'other text');
  ${popup}
  await page.goto(${js(t.page('/plain', { n }))}); await page.hover('#count'); await page.click('#count');
  return 'worked'`;

export const focus = set('focus', {
  options: { atOnce: 1 },
  pages: {
    '/opens': (hit) =>
      page(
        'Opens',
        `<input id="field" aria-label="Field"><a id="link" target="_blank" href="/plain?k=${hit.k}">Another tab</a>
         <button id="window" onclick="window.open('/opens?k=${hit.k}', '', 'width=450,height=300')">Window</button>`,
      ),
    '/asks-first': page(
      'Asks first',
      `<input id="field" aria-label="Field"><script>addEventListener('beforeunload', (e) => e.preventDefault())</script>`,
    ),
    '/watches': page(
      'Watches',
      // Chrome's bar "is being debugged" comes into a new tab a moment later and makes its page a little lower.
      `<script>for (const type of ['blur', 'focus']) addEventListener(type, () => tell('lost', type));
       let was = [innerWidth, innerHeight];
       addEventListener('resize', () => {
         const bar = innerWidth === was[0] && Math.abs(innerHeight - was[1]) < 100;
         tell('lost', bar ? 'bar' : 'resize'); was = [innerWidth, innerHeight];
       });
       document.addEventListener('visibilitychange', () => tell('lost', document.visibilityState))</script>`,
    ),
  },
  checks: [
    check('every new tab can be clicked at once', drawsAtOnce),
    check('while agents work, the person’s page stays in front and keeps the focus', async (t) => {
      const mine = await t.bench.person(t.page('/watches'));
      await t.witness.page(mine, 'focus()');
      const title = await t.bench.display?.inFront();
      const home = (await t.witness.tab(mine))?.windowId;
      // Also a tab that is there for a moment only.
      await t.witness.browser(`(globalThis.fronts = [],
        chrome.tabs.onActivated.addListener((x) => { if (x.windowId === ${home}) fronts.push(x.tabId) }), 1)`);
      const before = t.told('lost').length;
      const all = await Promise.all([1, 2, 3].map((n) => t.run(work(t, n))));
      t.is(
        all.every((r) => /worked/.test(r.rest)),
        'the work was done',
        all.map((r) => r.text),
      );
      const seen = await t.witness.tab(mine);
      t.is(seen?.active === true, 'the person’s tab is in front', seen);
      t.is((await t.bench.display?.inFront()) === title, 'and its window', await t.bench.display?.inFront());
      const fronts = await t.witness.browser('fronts');
      t.is(js(fronts) === '[]', 'no other tab came to the front of the person’s window', fronts);
      const lost = t.told('lost').slice(before);
      t.is(!lost.some((x) => x.data === 'hidden' || x.data === 'resize'), 'it was never covered', lost);
      const focused = await t.witness.page(mine, 'document.hasFocus()');
      t.is(focused === true, 'and has the focus at the end', focused);
      const windows = await Promise.all(all.flatMap((r) => r.tabs).map((x) => t.witness.tab(x)));
      t.is(
        windows.every((x) => x && x.windowId !== seen?.windowId),
        'the agents’ tabs are in a window of their own',
        windows,
      );
    }),
    check('what a pop-up of an agent opens goes into the agents’ window', async (t) => {
      const mine = await t.bench.person(t.page('/watches'));
      const r = await t.run(`await page.goto(${js(t.page('/opens'))});
        const [small] = await Promise.all([page.waitForEvent('popup'), page.click('#window')]);
        const [opened] = await Promise.all([small.waitForEvent('popup'), small.click('#link')]);
        await opened.click('#count'); return 'worked'`);
      t.has(r.rest, /worked/, 'the work was done');
      await staysInFront(t, mine);
      const home = (await t.witness.tab(mine))?.windowId;
      const all = await Promise.all(r.tabs.map((x) => t.witness.tab(x)));
      t.is(
        all.length === 3 && all.every((x) => x && x.windowId !== home),
        'no tab of it is in the person’s window',
        all,
      );
    }),
    check('an agent works in a tab of the person that is behind: the one in front stays there', async (t) => {
      const mine = await t.bench.person(t.page('/watches'));
      const windowId = (await t.witness.tab(mine))!.windowId;
      const behind = (path: string) => t.witness.open(t.page(path), { active: false, windowId });
      const opens = await t.run(
        `const [p] = await Promise.all([page.waitForEvent('popup'), page.click('#link')]); await p.click('#count'); return 'worked'`,
        { tab: `here/chrome:${await behind('/opens')}` },
      );
      t.has(opens.rest, /worked/, 'its page opened a tab');
      await staysInFront(t, mine);
      const asks = await t.run(
        `page.on('dialog', (one) => one.accept()); await page.fill('#field', 'x'); await page.click('#field'); await page.goto(${js(t.page('/plain'))}); return 'left it'`,
        { tab: `here/chrome:${await behind('/asks-first')}` },
      );
      t.has(asks.rest, /left it/, 'another one asked whether it may be left');
      await staysInFront(t, mine);
    }),
    check(
      'an agent clicks in a tab that is in front in another window of the person’s: the front comes back at once',
      async (t) => {
        const behind = await t.bench.person(t.page('/plain'));
        const window = Number(await t.witness.browser(`chrome.windows.create().then((w) => w.id)`));
        const front = await t.bench.person(t.page('/watches'), { windowId: window });
        await until('the new window to be in front', () => t.witness.page(front, 'document.hasFocus()'));
        const r = await t.run(`await page.click('#count'); await page.click('#count'); return 'clicked'`, {
          tab: `here/chrome:${behind}`,
        });
        t.has(r.rest, /clicked/, 'the clicks were made');
        t.is((await t.witness.page(behind, 'out.textContent')) === '2', 'and arrived');
        await until('the focus to be back', () => t.witness.page(front, 'document.hasFocus()'));
        // By its page's name: the title of the window can come after the page.
        if (t.bench.display) t.has(await t.bench.display.inFront(), /Watches/, 'its window is in front');
      },
    ),
    // Not when a page opens a tab itself: on Linux that is an exception of SPEC.md, "What you may notice". On Windows and
    // macOS test/system/browser-side/front.test.ts looks at it.
    check('another app in front stays in front', async (t) => {
      const d = t.bench.display;
      if (!d) return;
      const opened = await t.run(`await page.goto(${js(t.page('/opens'))}); await page.click('#link')`);
      const tab = /a new tab: (\S+),/.exec(opened.told)?.[1];
      await d.otherApp();
      t.has(await d.inFront(), /Another app/, 'it is in front');
      const all = await Promise.all([
        ...[4, 5].map((n) => t.run(work(t, n, ''))),
        t.run(`await page.click('#count'); return 'worked'`, { ...(tab && { tab }) }),
      ]);
      t.is(
        tab !== undefined && all.every((r) => /worked/.test(r.rest)),
        'the work was done',
        all.map((r) => r.text),
      );
      t.has(await d.inFront(), /Another app/, 'and it still is');
    }),
    check('it works with the agents’ window minimised', async (t) => {
      const first = await t.run(`await page.goto(${js(t.page('/plain'))})`);
      const window = (await t.witness.tab(first.tab))?.windowId;
      await t.witness.browser(`chrome.windows.update(${window}, { state: 'minimized' }).then(() => 1)`);
      await until(
        'the window to be gone',
        async () => (await t.witness.browser(`chrome.windows.get(${window}).then((w) => w.state)`)) === 'minimized',
      );
      const [old, fresh] = await Promise.all([
        t.run(`await page.click('#count'); return 'clicked'`, { tab: first.tab }),
        t.run(work(t, 6)),
      ]);
      t.has(old.rest, /clicked/, 'in a tab that was open');
      t.has(fresh.rest, /worked/, 'and in new ones');
    }),
  ],
});

/** Most people have their browser as large as the screen. Then the agents' window is made behind it and never seen. */
export const behindAMaximisedWindow = set('behind-a-maximised-window', {
  checks: [
    check('every new tab can be clicked at once behind a maximised window', async (t) => {
      await maximise(t);
      await drawsAtOnce(t);
    }),
    check('a tab goes on taking clicks there and gives a picture', async (t) => {
      await maximise(t);
      const r = await t.run(`await page.goto(${js(t.page('/plain'))});
        for (let i = 0; i < 5; i++) await page.click('#count', { timeout: ${SOON_MS} });
        const picture = (await page.screenshot()).length > 1000 ? 'came' : 'is empty';
        return 'clicks ' + await page.textContent('#out') + ', the picture ' + picture`);
      t.has(r.rest, /clicks 5, /, 'each click arrived once');
      t.has(r.rest, /the picture came/, 'the screenshot has content');
    }),
  ],
});

/** What comes in front of it goes again at once. */
async function staysInFront(t: Test, mine: number): Promise<void> {
  const isBack = await happens(async () => (await t.witness.tab(mine))?.active === true, SOON_MS);
  t.is(isBack, 'the person’s tab is in front', await t.witness.tabs());
}

async function maximise(t: Test): Promise<void> {
  const window = (await t.witness.tab(t.bench.persons[0]?.id ?? 0))?.windowId;
  await t.witness.browser(`chrome.windows.update(${window}, { state: 'maximized' }).then(() => 1)`);
}

/** A page that never draws looks open, but every click in it waits until its time is up. */
async function drawsAtOnce(t: Test): Promise<void> {
  const code = (n: number) => `const p = await open(${js(t.page('/plain', { n }))});
    const start = Date.now(); await p.click('#count', { timeout: ${SOON_MS} }); const took = Date.now() - start;
    await p.close(); return 'took ' + took`;
  const wrong: string[] = [];
  for (let n = 1; n <= 12; n++) {
    const r = await t.run(code(n));
    if (!/took \d+/.test(r.rest)) wrong.push(`tab ${n}: ${r.text.slice(0, 300)}`);
  }
  t.is(wrong.length === 0, `${wrong.length} of 12 could not be clicked`, wrong.join('\n'));
}
