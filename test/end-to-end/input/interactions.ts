// What a person can do on a page, one by one. The pages count only events that a real device could have made.
import { check, js, set, type Test } from '../support/checks.ts';
import type { Said } from '../support/agent.ts';
import { FILLER, page } from '../support/site/kit.ts';

/** Reports only what came from a mouse or a keyboard. */
const real = (event: string, id: string, code: string) =>
  `<script>document.getElementById('${id}').addEventListener('${event}', (e) => { if (e.isTrusted) { ${code} } })</script>`;

const PAGES = {
  '/hover': page(
    'Hover',
    `<style>#menu ul { display: none } #menu:hover ul { display: block }</style>${FILLER}
     <div id="menu">Menu<ul><li><button id="archive">Archive</button></li></ul></div>${real('click', 'archive', "tell('did', 'archived')")}`,
  ),
  '/clicks': page(
    'Clicks',
    `${FILLER}<p id="twice">Twice</p><p id="right">Right</p><button id="rename" hidden>Rename</button>
     ${real('dblclick', 'twice', "tell('did', 'double')")}${real('contextmenu', 'right', "e.preventDefault(); rename.hidden = false; tell('did', 'menu')")}${real('click', 'rename', "tell('did', 'renamed')")}`,
  ),
  '/drag': page(
    'Drag',
    `<ul id="list"><li draggable="true" id="a">First</li><li draggable="true" id="b">Second</li><li draggable="true" id="c">Third</li></ul><script>
       let what; list.addEventListener('dragstart', (e) => { if (e.isTrusted) what = e.target }); list.addEventListener('dragover', (e) => e.preventDefault());
       list.addEventListener('drop', (e) => { e.preventDefault(); if (what) { e.target.after(what); tell('did', list.innerText.split(/\\s+/).join()) } })</script>`,
  ),
  '/slide': page(
    'Slide',
    `<div id="puzzle" style="width:300px;height:40px;background:#ddd;position:relative"><div id="piece" style="width:40px;height:40px;background:#36c;position:absolute;left:0"></div></div><script>
       let from = null, steps = 0; piece.onpointerdown = (e) => { if (e.isTrusted) { from = e.clientX; piece.setPointerCapture(e.pointerId) } };
       piece.onpointermove = (e) => { if (from !== null) { steps++; piece.style.left = e.clientX - from + 'px' } };
       piece.onpointerup = (e) => { tell('did', { at: Math.round(e.clientX - from), steps }); from = null }</script>`,
  ),
  '/draw': page(
    'Draw',
    `<canvas id="c" width="300" height="200" style="border:1px solid"></canvas><script>
       const x = c.getContext('2d'); let down = false, n = 0; c.onmousedown = (e) => { down = e.isTrusted; x.beginPath(); x.moveTo(e.offsetX, e.offsetY) };
       c.onmousemove = (e) => { if (down) { x.lineTo(e.offsetX, e.offsetY); x.stroke(); n++ } }; c.onmouseup = () => { down = false; tell('did', n) }</script>`,
  ),
  '/drop': page(
    'Drop',
    `<div id="zone" style="width:300px;height:100px;border:2px dashed">Drop files here</div><input id="hidden-input" type="file" hidden><script>
       zone.ondragover = (e) => e.preventDefault(); zone.ondrop = async (e) => { e.preventDefault(); const [f] = e.dataTransfer.files; tell('did', f ? f.name + ': ' + await f.text() : 'nothing') }</script>`,
  ),
  '/copy': page(
    'Copy',
    `<p id="text">Carry this text</p><textarea id="to" aria-label="To"></textarea><button id="copy" onclick="navigator.clipboard.writeText('copied by the page').then(() => tell('did', 'copied'), (e) => tell('did', e.name))">Copy</button>
     <script>to.addEventListener('paste', (e) => { if (e.isTrusted) tell('did', 'pasted ' + e.clipboardData.getData('text')) })</script>`,
  ),
  '/rich': page(
    'Rich',
    `<div id="editor" contenteditable="true" aria-label="Editor" style="min-height:100px;border:1px solid"></div><script>
       editor.addEventListener('keyup', () => tell('html', editor.innerHTML))</script>`,
  ),
  '/keys': page(
    'Keys',
    `${FILLER}<script>addEventListener('keydown', (e) => { if (e.isTrusted && e.ctrlKey && e.key === 's') { e.preventDefault(); tell('did', 'saved') } if (e.isTrusted && e.key === 'ArrowDown') tell('did', 'down') })</script>`,
  ),
  '/inputs': page(
    'Inputs',
    `<form onsubmit="event.preventDefault(); tell('did', Object.fromEntries([...new FormData(this)].map(([k, v]) => [k, k === 'many' ? new FormData(this).getAll('many').join('+') : v])))">
     <input type="date" name="date" aria-label="Date"><input type="time" name="time" aria-label="Time"><input type="color" name="color" aria-label="Color"><input type="range" name="range" aria-label="Range">
     <input list="towns" name="town" aria-label="Town"><datalist id="towns"><option>Prague</option></datalist><select name="many" multiple aria-label="Many"><option>One</option><option>Two</option><option>Three</option></select>
     <label><input type="radio" name="size" value="s">Small</label><label><input type="radio" name="size" value="l">Large</label><button>Send</button></form>`,
  ),
  '/scroll': page(
    'Scroll',
    `<div id="panel" style="height:200px;overflow:auto;border:1px solid"></div><script>
       let n = 0; const more = () => { for (let i = 0; i < 20; i++) { const p = document.createElement('p'); p.textContent = 'Row ' + ++n; panel.append(p) } }; more();
       panel.onscroll = () => { if (panel.scrollTop + 250 > panel.scrollHeight && n < 100) { more(); tell('did', n) } }</script>`,
  ),
  '/full': page(
    'Full',
    `<button id="full" onclick="document.documentElement.requestFullscreen().then(() => tell('did', !!document.fullscreenElement), (e) => tell('did', e.message))">Full screen</button>`,
  ),
  '/sound': page(
    'Sound',
    `<button id="play" onclick="const a = new AudioContext(); a.resume().then(() => { const o = a.createOscillator(); o.connect(a.destination); o.start(); setTimeout(() => tell('did', a.state + ' ' + (a.currentTime > 0)), 500) })">Play</button>`,
  ),
  '/seen': page(
    'Seen',
    `${FILLER.repeat(12)}<p id="low">Low</p><script>
       new IntersectionObserver(([e]) => { if (e.isIntersecting) tell('did', { seen: document.visibilityState, focus: document.hasFocus() }) }).observe(low);
       let frames = 0; const draw = () => { if (++frames === 30) tell('draws', frames); requestAnimationFrame(draw) }; draw();</script>`,
  ),
  '/size': page(
    'Size',
    `<meta name="viewport" content="width=device-width">${FILLER}<script>addEventListener('resize', () => tell('did', innerWidth))</script>`,
  ),
  '/undo': page('Undo', `<input id="field" aria-label="Field">`),
};

const did = (t: Test) => t.told('did').map((x) => x.data);
const DEEDS: { name: string; path: keyof typeof PAGES; code: string; right: (t: Test, r: Said) => boolean }[] = [
  {
    name: 'a menu that opens under the pointer',
    path: '/hover',
    code: `await page.hover('#menu'); await page.click('text=Archive')`,
    right: (t) => did(t).includes('archived'),
  },
  {
    name: 'double click, right click, and the menu of the page',
    path: '/clicks',
    code: `await page.dblclick('#twice'); await page.click('#right', { button: 'right' }); await page.click('text=Rename')`,
    right: (t) => did(t).join() === 'double,menu,renamed',
  },
  {
    name: 'dragging an item in a list',
    path: '/drag',
    code: `await page.dragAndDrop('#a', '#c')`,
    right: (t) => did(t).includes('Second,Third,First'),
  },
  {
    name: 'dragging a piece with the mouse',
    path: '/slide',
    code: `const b = await page.locator('#piece').boundingBox(); await page.mouse.move(b.x + 20, b.y + 20); await page.mouse.down(); await page.mouse.move(b.x + 170, b.y + 22, { steps: 12 }); await page.mouse.up()`,
    right: (t) => js(did(t)[0]).startsWith('{"at":150,"steps":1'),
  },
  {
    name: 'drawing',
    path: '/draw',
    code: `const b = await page.locator('#c').boundingBox(); await page.mouse.move(b.x + 20, b.y + 20); await page.mouse.down(); await page.mouse.move(b.x + 200, b.y + 120, { steps: 10 }); await page.mouse.up()`,
    right: (t) => Number(did(t)[0]) >= 10,
  },
  {
    name: 'dropping a file on the page',
    path: '/drop',
    code: `const data = await page.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(['dropped text'], 'n.txt')); return d });
      for (const type of ['dragenter', 'dragover', 'drop']) await page.dispatchEvent('#zone', type, { dataTransfer: data })`,
    right: (t) => did(t)[0] === 'n.txt: dropped text',
  },
  {
    name: 'an editor with bold text',
    path: '/rich',
    code: `await page.click('#editor'); await page.keyboard.type('plain '); await page.keyboard.press('ControlOrMeta+b'); await page.keyboard.type('bold')`,
    right: (t) => /plain.*<(b|strong|span[^>]*bold[^>]*)>bold/.test(String(t.told('html').at(-1)?.data)),
  },
  {
    name: 'shortcuts of the page',
    path: '/keys',
    code: `await page.click('h1'); await page.keyboard.press('Control+s'); await page.keyboard.press('ArrowDown')`,
    right: (t) => did(t).join() === 'saved,down',
  },
  {
    name: 'date, time, colour, slider, suggestions, lists and choices',
    path: '/inputs',
    code: `await page.getByLabel('Date').fill('2026-12-24'); await page.getByLabel('Time').fill('09:30'); await page.getByLabel('Color').fill('#ff0000'); await page.getByLabel('Range').fill('70');
      await page.getByLabel('Town').fill('Prague'); await page.getByLabel('Many').selectOption(['One', 'Three']); await page.getByLabel('Large').check(); await page.click('text=Send')`,
    right: (t) =>
      js(did(t)[0]) ===
      js({
        date: '2026-12-24',
        time: '09:30',
        color: '#ff0000',
        range: '70',
        town: 'Prague',
        many: 'One+Three',
        size: 'l',
      }),
  },
  {
    name: 'a panel that loads more when scrolled',
    path: '/scroll',
    code: `await page.hover('#panel'); for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, 700); await sleep(150) }`,
    right: (t) => did(t).includes(100),
  },
  {
    name: 'sound',
    path: '/sound',
    code: `await page.click('#play'); await sleep(900)`,
    right: (t) => did(t)[0] === 'running true',
  },
  {
    name: 'a hidden tab passes for a visible one',
    path: '/seen',
    code: `await page.locator('#low').scrollIntoViewIfNeeded(); await sleep(1500)`,
    right: (t) => js(did(t)[0]) === js({ seen: 'visible', focus: true }) && t.told('draws').length === 1,
  },
  {
    name: 'the size of a phone',
    path: '/size',
    code: `await page.setViewportSize({ width: 390, height: 800 }); await sleep(300)`,
    // The size is taken back when the script is over, and the page hears that too.
    right: (t) => did(t).includes(390),
  },
];

export const interactions = set('interactions', {
  options: { atOnce: 4 },
  pages: PAGES,
  checks: [
    ...DEEDS.map(({ name, path, code, right }) =>
      check(name, async (t) => {
        const r = await t.run(`await page.goto(${js(t.page(path))}); ${code}; await sleep(300); return 'did it'`);
        t.has(r.rest, /did it/, 'the script ran');
        t.is(right(t, r), 'the page saw it happen', { did: did(t), text: r.text });
      }),
    ),
    check('the same viewport in two scripts on one tab', async (t) => {
      const { tab } = await t.run(`await page.goto(${js(t.page('/size'))})`);
      const width = await t.witness.page(tab, 'innerWidth');
      for (const which of ['first', 'second']) {
        const r = await t.run(
          `log(page.viewportSize());
           await page.setViewportSize({ width: 390, height: 844 });
           log(await page.evaluate(() => [innerWidth, innerHeight]));
           return page.screenshot({ scale: 'css' })`,
          { tab },
        );
        t.is(r.ok && r.images.length === 1, `the ${which} script returned a screenshot`, r.text);
        t.has(r.rest, /null/, `no override before the ${which} script`);
        t.has(r.rest, /\[390,844\]/, `the page has the requested size in the ${which} script`);
        const png = Buffer.from(r.images[0]!.data, 'base64');
        t.is(png.readUInt32BE(16) === 390 && png.readUInt32BE(20) === 844, `the ${which} picture fits`);
        t.is((await t.witness.page(tab, 'innerWidth')) === width, `the width is back after the ${which} script`);
      }
    }),
    check(
      'full screen, or the reason why not',
      async (t) => {
        const r = await t.run(
          `await page.goto(${js(t.page('/full'))}); await page.click('#full'); await sleep(1000); return 'clicked'`,
        );
        const [end] = did(t);
        t.is(end === true || /full/i.test(r.told), 'full, or told why not', { end, text: r.text });
        await t.run(`await page.evaluate(() => document.exitFullscreen().catch(() => 0)); await page.close()`, {
          tab: r.tab,
        });
      },
      { alone: true },
    ),
    check(
      'selecting, copying and pasting with keys, and a copy button',
      async (t) => {
        const r =
          await t.run(`await page.goto(${js(t.page('/copy'))}); await page.click('#text', { clickCount: 3 }); await page.keyboard.press('ControlOrMeta+c');
        await page.click('#to'); await page.keyboard.press('ControlOrMeta+v'); await sleep(400); await page.click('#copy'); await sleep(400);
        await page.click('#to'); await page.keyboard.press('ControlOrMeta+v'); return 'did it'`);
        t.is(await t.heard('did', 3), 'the two pastes and the copy reached the site', r.text);
        const all = did(t).map((x) => String(x).trim());
        t.is(all.includes('pasted Carry this text'), 'the text of the page', { all, text: r.text });
        t.is(all.includes('copied') && all.includes('pasted copied by the page'), 'what its button copied', {
          all,
          text: r.text,
        });
      },
      { alone: true },
    ),
    check(
      'what the browser knows: history, bookmarks, cookies, downloads, windows, settings of sites, other extensions',
      async (t) => {
        const id = await t.witness.open(t.page('/plain', { visited: 'by-me' }));
        const calls = {
          history: `chrome('history.search', { text: 'by-me', maxResults: 5 })`,
          bookmark: `(async () => { const b = await chrome('bookmarks.create', { title: 'Made by the agent', url: 'https://example.com/' }); const l = await chrome('bookmarks.search', 'Made by the agent'); await chrome('bookmarks.remove', b.id); return l })()`,
          cookie: `(async () => { await chrome('cookies.set', { url: ${js(t.site.url)}, name: 'set-by-agent', value: 'yes' }); return chrome('cookies.getAll', { name: 'set-by-agent' }) })()`,
          downloads: `chrome('downloads.search', { limit: 3 })`,
          windows: `chrome('windows.getAll', { populate: true })`,
          site: `chrome('contentSettings.javascript.get', { primaryUrl: 'https://example.com' })`,
          extensions: `chrome('management.getAll')`,
        };
        const r = await t.run(
          `const out = {}; ${Object.entries(calls)
            .map(([k, c]) => `out.${k} = JSON.stringify(await ${c});`)
            .join(' ')} return out`,
        );
        for (const [what, words] of Object.entries({
          history: /visited=by-me/,
          bookmark: /Made by the agent/,
          cookie: /set-by-agent/,
          windows: /tabs/,
          site: /allow/,
          extensions: /other extensions/,
        }))
          t.has(r.rest, words, what);
        await t.witness.browser(`chrome.tabs.remove(${id})`);
        const off = await t.run(
          `const other = (await chrome('management.getAll')).find((x) => /other extensions/.test(x.name)); return 'can be read: ' + other.enabled`,
        );
        t.has(off.rest, /can be read: true/, 'one other extension');
      },
    ),
    check('groups, order and windows of tabs, with the same tab names', async (t) => {
      const r =
        await t.run(`const names = []; for (const n of [1, 2]) { const p = await open(${js(t.page('/plain'))} + '&n=' + n); names.push((await tabs()).find((x) => x.url === p.url()).id) }
        const group = await chrome('tabs.group', { tabIds: names }); await chrome('tabGroups.update', group, { title: 'Made by an agent' }); return 'grouped'`);
      t.has(r.rest, /grouped/, 'the script ran');
      const groups = await t.witness.browser(
        `chrome.tabs.query({}).then((l) => l.filter((x) => x.url.includes(${js(t.k)})).map((x) => x.groupId))`,
      );
      t.is(
        Array.isArray(groups) && groups.length === 2 && groups[0] === groups[1] && groups[0] !== -1,
        'both in one group',
        groups,
      );
    }),
  ],
});
