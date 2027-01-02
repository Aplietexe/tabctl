// Agents work in the background. Nothing comes to the front and the person's page keeps the focus, not even for a
// moment. That page and another extension write down each time.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { find } from '../support/browser.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { SOON_MS } from '../../harness/patience.ts';
import { page } from '../support/site/kit.ts';
import type { Display } from '../support/system.ts';
import { happens, sleep, until } from '../support/wait.ts';
import { EVERY, LONGEST } from './typing.ts';

/** What its page opens itself, the browser shows as the tab in front. */
const POPUP = `const [q] = await Promise.all([p.waitForEvent('popup'), p.click('#link')]);
  await q.click('#count'); await q.close();`;
const work = (t: Test, n: number, popup = POPUP) => `
  const p = await open(${js(t.page('/opens', { n }))});
  await p.click('#field'); await p.keyboard.type('some text'); await p.fill('#field', 'other text');
  ${popup}
  await page.goto(${js(t.page('/plain', { n }))}); await page.hover('#count'); await page.click('#count');
  return 'worked'`;

/** What Chrome shows over a page. It wants the window in front for each, and mostly once more when that is gone. */
const SHOWN = {
  alert: `alert('x')`,
  confirm: `tell('confirmed', confirm('x'))`,
  prompt: `prompt('x')`,
  print: `print()`,
  picture: `documentPictureInPicture.requestWindow({ width: 200, height: 200 })`,
  leave: `onbeforeunload = (e) => e.preventDefault(); location.href = '/plain'`,
};

type App = Awaited<ReturnType<Display['otherApp']>>;
/** The person writes in another app while this happens. */
async function typesOn(t: Test, app: App, name: string, happensThen: () => Promise<void>): Promise<void> {
  const d = t.bench.display!;
  const [start, before] = [d.focus.length - 1, app.typed().length];
  const typing = d.type('abcdefghijklmnopqrstuvwxyz'.repeat(4), 2 * EVERY);
  await happensThen();
  const lost = (await typing.stop()).length - (app.typed().length - before);
  const since = [...d.focus.slice(start), { window: Number(app.id), at: Date.now() }];
  const away = since.flatMap(({ window, at }, i) =>
    window !== Number(app.id) && since[i + 1] ? [since[i + 1]!.at - at] : [],
  );
  t.is((await d.xdotool('getactivewindow')) === app.id, `${name}: the app is in front`, away);
  t.is(Math.max(0, ...away) <= LONGEST, `${name}: it was away for a moment at most`, away);
  const most = away.reduce((sum, ms) => sum + 1 + ms / EVERY, 0);
  t.is(lost <= most, `${name}: its letters arrived`, { away, lost });
}

export const focus = set('focus', {
  options: { atOnce: 1 },
  pages: {
    '/opens': (hit) =>
      page(
        'Opens',
        `<input id="field" aria-label="Field"><a id="link" target="_blank" href="/plain?k=${hit.k}">Another tab</a>
         <button id="window" onclick="window.open('/plain?k=${hit.k}', '', 'width=450,height=300')">Another window</button>`,
      ),
    '/shows': page(
      'Shows',
      `${Object.entries(SHOWN)
        .map(([id, code]) => `<button id="${id}" onclick="soon(() => { ${code} })">${id}</button>`)
        .join('')}
       <script>const later = Number(new URLSearchParams(location.search).get('later'));
         const soon = (show) => (later ? setTimeout(show, later) : show());</script>`,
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
    check(
      'an agent clicks in a tab that is in front in another window of the person’s: the front comes back at once',
      async (t) => {
        const windowId = await personalWindow(t);
        const behind = await t.bench.person(t.page('/plain'), { windowId });
        const window = Number(await t.witness.browser('chrome.windows.create().then(w => w.id)'));
        const front = await t.bench.person(t.page('/watches'), { windowId: window });
        await until('the new window to be in front', () => t.witness.page(front, 'document.hasFocus()'));
        const r = await t.run(`await page.click('#count'); await page.click('#count'); return 'clicked'`, {
          tab: `here/chrome:${behind}`,
        });
        t.has(r.rest, /clicked/, 'the clicks were made');
        t.is((await t.witness.page(behind, 'out.textContent')) === '2', 'and arrived');
        await until('the focus to be back', () => t.witness.page(front, 'document.hasFocus()'));
        // By its page's name: the title of the window can come after the page.
        const d = t.bench.display;
        if (!d) return;
        t.has(await d.inFront(), /Watches/, 'its window is in front');
        await t.witness.browser(`chrome.windows.update(${window}, {left:0,top:0,width:600,height:750}).then(()=>1)`);
        await t.witness.browser(
          `chrome.windows.update(${windowId}, {left:650,top:0,width:650,height:750}).then(()=>1)`,
        );
        using app = await d.otherApp();
        for (const picked of [behind, front])
          await t.witness.page(
            picked,
            `
            addEventListener("pointerdown", e => { if (e.target.id !== "count") window.typed = "" });
            addEventListener("keydown", e => window.typed += e.key)`,
          );
        for (const [picked, x, hold] of [
          [behind, 1050, { to: 'program', type: 'mouseReleased' }],
          [front, 250, { to: 'extension', type: 'mousePressed' }],
          [front, 'activate', { to: 'extension', type: 'mousePressed' }],
        ] as const) {
          if (x === 'activate') {
            await d.click(1050, 500);
            t.has(await d.inFront(), /Plain/, 'the agent will click in the window in front');
            await t.witness.page(front, 'window.typed = ""');
          }
          const held = await t.bench.gate.when(
            { ...hold, method: 'Input.dispatchMouseEvent' },
            { does: 'hold', times: 1 },
          );
          const clicking = t.run(
            `await page.hover('#count'); await page.mouse.down(); await page.mouse.up(); return 'clicked'`,
            { tab: `here/chrome:${behind}` },
          );
          try {
            await held.caught;
            if (picked === behind)
              await t.witness.browser(`chrome.windows.update(${windowId}, {drawAttention:true}).then(()=>1)`);
            if (x === 'activate') {
              await t.witness.browser(`chrome.windows.update(${window}, {focused:true}).then(()=>1)`);
              await until('the requested window to be in front', async () => /Watches/.test(await d.inFront()));
            } else {
              await d.click(x, 500);
              t.is((await t.witness.page(picked, 'window.typed')) === '', 'the person clicked the exposed page');
            }
          } finally {
            held.release();
          }
          t.has((await clicking).rest, /clicked/, 'the agent finished the click');
          await d.xdotool('type', 'xyz');
          t.is(
            (await t.witness.page(picked, 'window.typed')) === 'xyz',
            'the chosen window received the keys',
            d.focus,
          );
        }
        t.is((await t.witness.page(behind, 'out.textContent')) === '5', 'all three overlapping clicks arrived');
        t.is(app.typed() === '', 'the other app got none');
      },
    ),
    check('another app in front stays in front', async (t) => {
      const d = t.bench.display;
      if (!d) return;
      const opened = await t.run(`await page.goto(${js(t.page('/opens'))}); await page.click('#link')`);
      const tab = /a new tab: (\S+),/.exec(opened.told)?.[1];
      using app = await d.otherApp();
      t.is((await d.xdotool('getactivewindow')) === app.id, 'it is in front', d.focus);
      const all = await Promise.all([
        ...[4, 5].map((n) => t.run(work(t, n, ''))),
        t.run(`await page.click('#count'); return 'worked'`, { ...(tab && { tab }) }),
      ]);
      t.is(
        tab !== undefined && all.every((r) => /worked/.test(r.rest)),
        'the work was done',
        all.map((r) => r.text),
      );
      t.is((await d.xdotool('getactivewindow')) === app.id, 'and it still is', d.focus);
      const popup = await t.run(
        `const [q] = await Promise.all([page.waitForEvent('popup'), page.click('#window')]); await q.waitForLoadState(); return q.title()`,
        { tab: opened.tab },
      );
      t.has(popup.rest, /Plain/, 'the popup loaded');
      const separate = await t.witness.browser("chrome.windows.getAll().then(ws => ws.some(w => w.type === 'popup'))");
      t.is(separate === true, 'it opened in a separate window');
      t.is(
        await happens(async () => (await d.xdotool('getactivewindow')) === app.id, SOON_MS),
        'the app has focus while the popup is open',
        d.focus,
      );
    }),
    check('another app keeps the keyboard when a page opens a tab, until the person switches to Chrome', async (t) => {
      const d = t.bench.display;
      if (!d) return;
      const windowId = await personalWindow(t);
      const mine = await t.bench.person(t.page('/watches'), { windowId });
      await t.witness.browser(`chrome.windows.update(${windowId}, {focused:true}).then(()=>1)`);
      using app = await d.otherApp();
      const script = await t.run(`await page.goto(${js(t.page('/opens'))}); return 'opened'`);
      t.has(script.rest, /opened/, 'the script opened its tab');
      await d.xdotool('type', 'abc');
      t.is((await d.xdotool('getactivewindow')) === app.id, 'the script left the other app in front', d.focus);
      const start = d.focus.length;
      const opened = await t.run(
        `const [q] = await Promise.all([page.waitForEvent('popup'), page.click('#link')]); await q.waitForLoadState(); return q.title()`,
        { tab: script.tab },
      );
      t.has(opened.rest, /Plain/, 'the page opened its tab');
      t.is(
        d.focus.slice(start).every(({ window }) => window === Number(app.id)),
        'no intervening keyboard handoff',
        d.focus.slice(start),
      );
      await d.xdotool('type', 'def');
      t.is((await d.xdotool('getactivewindow')) === app.id, 'the page left the other app in front', d.focus);
      t.is(await happens(() => app.typed() === 'abcdef', SOON_MS), 'all the letters arrived', app.typed());
      const held = await t.bench.gate.when(
        { to: 'program', method: 'Input.dispatchMouseEvent', type: 'mouseReleased' },
        { does: 'hold', times: 1 },
      );
      const loaded = () => t.witness.browser(`chrome.tabs.query({ title: 'Plain*' }).then((all) => all.length)`);
      const before = Number(await loaded());
      await d.xdotool('mousemove', '700', '500');
      const under = () => d.xdotool('getmouselocation');
      const theirs = await under();
      const clicking = t.run(`await page.click('#link'); return 'done'`, { tab: script.tab });
      try {
        await held.caught;
        // The new tab brings its window up for a few ms (SPEC.md, "What you may notice"). Nobody aims at that.
        await until('the second tab', async () => Number(await loaded()) > before);
        await until('the person to see their window', async () => (await under()) === theirs);
        await d.click(700, 500);
        await d.xdotool('type', 'ghi');
      } finally {
        held.release();
      }
      t.has((await clicking).rest, /done/, 'the agent finished its click');
      t.is((await t.witness.tab(mine))?.active === true, 'the same tab is selected');
      t.has(await d.inFront(), /Watches/, 'the person is in Chrome');
      t.is(await t.heard('key', 3), 'their keys reached Chrome', t.told('key'));
    }),
    check('another app keeps the keyboard after closing its menu during overlapping agent clicks', async (t) => {
      const d = t.bench.display;
      if (!d) return;
      const windowId = await personalWindow(t);
      const mine = await t.bench.person(t.page('/plain'), { windowId });
      await t.witness.page(mine, "addEventListener('pointerdown', (e) => tell('press', e.target.id))");
      const script = await t.run(`await page.goto(${js(t.page('/opens'))})`);
      using app = await d.otherApp();
      const held = await t.bench.gate.when(
        { to: 'program', method: 'Input.dispatchMouseEvent', type: 'mouseReleased' },
        { does: 'hold', times: 1 },
      );
      const first = t.run(`await page.click('#field'); return 'done'`, { tab: script.tab });
      const start = d.focus.length;
      try {
        await held.caught;
        await d.xdotool('key', 'alt+space', 'key', 'Escape');
        await d.xdotool('type', '--delay', '100', 'abc');
        const result = await t.run(`await page.click('#count'); return 'clicked'`, { tab: `here/chrome:${mine}` });
        t.has(result.rest, /clicked/, 'the second click was made');
      } finally {
        held.release();
      }
      t.has((await first).rest, /done/, 'the first click finished');
      t.is(
        d.focus.slice(start).every(({ window }) => window === Number(app.id)),
        'no intervening keyboard handoff',
        d.focus.slice(start),
      );
      await d.xdotool('type', 'def');
      t.is((await d.xdotool('getactivewindow')) === app.id, 'the other app stayed in front', d.focus);
      t.is(await happens(() => app.typed() === 'abcdef', SOON_MS), 'all the letters arrived', app.typed());
      t.is(
        (await t.heard('press')) && t.told('press')[0]?.data === 'count',
        'one press on the button',
        t.told('press'),
      );
      t.is((await t.witness.page(mine, 'out.textContent')) === '1', 'the selected tab received exactly one click');
      t.is(t.told('key').length === 0, 'it received no typing', t.told('key'));

      const { folder, env } = t.bench.browser.settings;
      await promisify(execFile)(find(), [`--user-data-dir=${folder}`, t.page('/watches')], { env });
      t.is(
        await happens(async () => /Watches/.test(await d.inFront()), SOON_MS),
        'a link from another app opens in front',
        d.focus,
      );
      const popup = await t.run(`const p = page; ${POPUP} return 'done'`, { tab: script.tab });
      t.has(popup.rest, /done/, 'a later agent click opened a tab');
      t.has(await d.inFront(), /Watches/, 'the link stayed in front');
    }),
    check('another app keeps the keyboard when Chrome shows something over a page of the person’s', async (t) => {
      const d = t.bench.display;
      if (!d) return;
      const windowId = await personalWindow(t);
      using app = await d.otherApp();
      for (const later of [0, 300]) {
        const tab = await t.bench.person(t.page('/shows', { later }), { windowId });
        t.bench.noLongerUntouched(tab);
        await d.xdotool('windowactivate', '--sync', app.id);
        for (const id of Object.keys(SHOWN))
          await typesOn(t, app, `${id} after ${later} ms`, async () => {
            const r = await t.run(
              `page.on('dialog', async (one) => { await sleep(200); await one.accept() });
               await page.click('#${id}'); await sleep(${later + 700});
               await page.reload(); await sleep(300); return 'done'`,
              { tab: `here/chrome:${tab}` },
            );
            t.has(r.rest, /done/, `the page showed ${id}`);
          });
      }
    }),
    check('and also when the script has ended by then', async (t) => {
      const d = t.bench.display;
      if (!d) return;
      const windowId = await personalWindow(t);
      const tab = await t.bench.person(t.page('/shows', { later: 1_000 }), { windowId });
      t.bench.noLongerUntouched(tab);
      const theirs = await d.xdotool('getactivewindow');
      using app = await d.otherApp();
      await typesOn(t, app, 'a question', async () => {
        const r = await t.run(`await page.click('#confirm'); return 'done'`, { tab: `here/chrome:${tab}` });
        t.has(r.rest, /done/, 'the script has ended');
        await sleep(1_800);
      });
      t.is(t.told('confirmed').length === 0, 'nobody answered it', t.told('confirmed'));
      await d.xdotool('windowactivate', '--sync', theirs);
      await d.xdotool('key', 'Return');
      const isAnswered = (await t.heard('confirmed')) && t.told('confirmed')[0]?.data === true;
      t.is(isAnswered, 'the person can', t.told('confirmed'));
    }),
    check('who comes back to Chrome through Chrome stays there when a page asks something later', async (t) => {
      const d = t.bench.display;
      if (!d) return;
      const windowId = await personalWindow(t);
      const tab = await t.bench.person(t.page('/shows', { later: 300 }), { windowId });
      t.bench.noLongerUntouched(tab);
      const theirs = await d.xdotool('getactivewindow');
      using app = await d.otherApp();
      for (const id of ['alert', 'print']) {
        await d.xdotool('windowactivate', '--sync', app.id);
        await t.run('return page.title()', { tab: `here/chrome:${tab}` });
        const start = d.focus.length - 1;
        await t.witness.browser(`chrome.windows.update(${windowId}, { focused: true }).then(() => 1)`);
        const isBack = async (): Promise<boolean> => (await d.xdotool('getactivewindow')) === theirs;
        await until('the person to be in Chrome', isBack);
        await sleep(500);
        const r = await t.run(
          `page.on('dialog', async (one) => { await sleep(200); await one.accept() });
           await page.click('#${id}'); await sleep(1_000); return 'done'`,
          { tab: `here/chrome:${tab}` },
        );
        t.has(r.rest, /done/, `the page showed ${id}`);
        t.is(await isBack(), `${id}: the person is still in Chrome`, d.focus.slice(start));
      }
    }),
    check('it works with the agents’ window minimised', async (t) => {
      const first = await t.run(`await page.goto(${js(t.page('/plain'))})`);
      const window = (await t.witness.tab(first.tab))?.windowId;
      // Only the person puts it away, and they go there for that.
      const d = t.bench.display;
      if (d) await d.xdotool('windowactivate', '--sync', await d.xdotool('search', '--name', `^Agents' window`));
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

async function personalWindow(t: Test): Promise<number> {
  return (await t.witness.tab(t.bench.persons[0]!.id))!.windowId;
}

async function maximise(t: Test): Promise<void> {
  const window = await personalWindow(t);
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
