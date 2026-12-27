// Tabs that no agent uses are not connected to, changed, read or written down. And no web page can reach tabctl.
import { readFileSync, readdirSync, readlinkSync, statSync } from 'node:fs';
import path from 'node:path';
import { check, js, set } from '../support/checks.ts';
import { FAULT } from '../support/fault.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { filesWith, inFiles } from '../support/system.ts';
import { sleep, until } from '../support/wait.ts';

/** Everything a script in the page could find changed. */
const LOOK = `JSON.stringify([
  Object.getOwnPropertyNames(window).sort().join(), Object.getOwnPropertyNames(document).join(), Object.getOwnPropertyNames(navigator).join(),
  ...['print', 'open', 'close', 'alert', 'confirm', 'prompt', 'fetch', 'showOpenFilePicker', 'getScreenDetails'].map((n) => n + ':' + window[n]),
  ...['getCurrentPosition', 'watchPosition'].map((n) => n + ':' + navigator.geolocation[n]), String(navigator.credentials?.get), String(Notification?.requestPermission),
  String(HTMLInputElement.prototype.click), String(Element.prototype.attachShadow), String(HTMLInputElement.prototype.showPicker), document.documentElement.outerHTML.length, seen.length])`;

/** Ports on which programs of this set listen, by the system's own list. */
function ports(home: string): number[] {
  const mine = new Set<string>();
  for (const pid of readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
    try {
      const at = path.join('/proc', pid);
      if (!/node/.test(readlinkSync(path.join(at, 'exe')))) continue;
      if (!readFileSync(path.join(at, 'environ'), 'utf8').split('\0').includes(`HOME=${home}`)) continue;
      for (const fd of readdirSync(path.join(at, 'fd'))) mine.add(readlinkSync(path.join(at, 'fd', fd)));
    } catch {
      // It ended meanwhile, or is not ours to look at.
    }
  }
  const lines = ['tcp', 'tcp6']
    .flatMap((f) => readFileSync(`/proc/net/${f}`, 'utf8').split('\n').slice(1))
    .map((l) => l.trim().split(/\s+/));
  const LISTENING = '0A';
  return lines
    .filter((l) => l[3] === LISTENING && mine.has(`socket:[${l[9]}]`))
    .map((l) => Number.parseInt(l[1]?.split(':')[1] ?? '', 16));
}

export const untouchedBrowsing = set('untouched-browsing', {
  options: { atOnce: 1 },
  pages: {
    '/quiet': page(
      'Quiet',
      `${FILLER}<button id="b">A button</button><a id="file" href="/file">File</a><script>const seen = []; new MutationObserver((l) => seen.push(...l)).observe(document, { subtree: true, childList: true, attributes: true })</script>`,
    ),
  },
  routes: {
    '/file': (hit, res) => {
      res.setHeader('content-disposition', `attachment; filename="${hit.query.get('whose') ?? 'x'}.txt"`);
      reply(res, 200, `file of ${hit.query.get('whose')}`);
    },
  },
  checks: [
    check('while agents work, the person’s tabs are not connected to, changed or read', async (t) => {
      const hidden = t.vault.privateWord();
      const before = await t.bench.person(t.page('/quiet', { a: hidden }));
      const first = await t.witness.page(before, LOOK);
      let working = true;
      const connected = new Set<number>();
      const watch = (async () => {
        for (; working; await sleep(60)) for (const id of await t.witness.connected()) connected.add(id);
      })();
      const work = Promise.all(
        Array.from({ length: 4 }, () =>
          t.run(
            `await page.goto(${js(t.page('/plain'))}); await look(page); for (let i = 0; i < 10; i++) await page.click('#count'); await tabs(); const p = await open(${js(t.page('/plain'))}); await p.click('#count'); await p.close(); return 1`,
          ),
        ),
      );
      // Not looked into while the agents work: that would be a connection too, mine.
      const during = await t.witness.open(t.page('/quiet', { b: hidden }), { active: false });
      await work;
      working = false;
      await watch;
      const mine = new Set([...t.bench.persons.map((x) => x.id), during]);
      t.is(
        [...connected].some((id) => !mine.has(id)),
        'agents’ tabs were seen connected',
        [...connected],
      );
      t.is(![...connected].some((id) => mine.has(id)), 'the person’s never', {
        connected: [...connected],
        mine: [...mine],
      });
      t.is((await t.witness.page(before, LOOK)) === first, 'the page finds nothing changed');
      const control = String(await t.witness.page(during, LOOK));
      t.is(control === first, 'nor one that was opened meanwhile', {
        first: String(first).slice(0, 400),
        control: control.slice(0, 400),
      });
    }),
    ...(['another page', 'the same page'] as const).map((where) =>
      check(`a download of the person’s while a script waits for one on ${where}: it is left alone`, async (t) => {
        const mine = await t.bench.person(t.page('/quiet'));
        const agent = await t.agent();
        const at = t.page('/quiet', where === 'the same page' ? {} : { other: 1 });
        const waits = agent.ask({
          code: `await page.goto(${js(at)}); await page.evaluate(() => tell('waits')); const d = await page.waitForEvent('download', { timeout: 6000 }); return 'got ' + d.suggestedFilename()`,
        });
        await until('the script to wait', () => t.told('waits').length > 0);
        await t.witness.page(mine, `file.href = '/file?whose=person-${t.k}&k=${t.k}', file.click(), seen.length = 0`, {
          click: true,
        });
        const file = path.join(t.bench.downloads, `person-${t.k}.txt`);
        await until('the file', () => readFileSync(file, 'utf8') === `file of person-${t.k}`);
        const said = await waits;
        t.is(!said.ok && /timeout/i.test(said.text), 'the script goes on waiting for its own', said.text);
        const kept = filesWith(t.bench.product.folder, (text) => text.includes(`person-${t.k}`));
        t.is(kept.length === 0, 'and there is no record of it', kept);
      }),
    ),
    check('what the person does while no agent works is written down nowhere, also when an error is', async (t) => {
      const hidden = t.vault.privateWord();
      const name = `mine-${t.k}`;
      const began = new Date().toISOString();
      const [front, behind] = await Promise.all([
        t.bench.person(t.page('/quiet', { a: hidden })),
        t.witness.open(t.page('/quiet', { b: hidden }), { active: false }),
      ]);
      await t.witness.page(front, `file.href = '/file?whose=${name}&k=${t.k}', file.click(), seen.length = 0`, {
        click: true,
      });
      const file = path.join(t.bench.downloads, `${name}.txt`);
      await until('the file', () => readFileSync(file, 'utf8') === `file of ${name}`);
      await t.witness.browser(`chrome.tabs.remove(${behind})`);
      const ended = new Date().toISOString();

      const { product } = t.bench;
      const lines = () => inFiles(product.folder, (text) => text.split('\n'));
      await product.fail();
      await until('the error to be written down', () => lines().some((line) => line.includes(FAULT)));
      const about = [hidden, name, String(front), String(behind)];
      const named = lines().filter((line) => about.some((word) => line.includes(word)));
      t.is(named.length === 0, 'neither the tabs, their addresses nor the file', named.slice(0, 10));
      // A line about a tab of an agent may be from then.
      const then = lines().filter((line) => {
        const [time = ''] = /\d{4}-\d\d-\d\dT[\d:.]+Z/.exec(line) ?? [];
        return time >= began && time <= ended && !/\btab \d+/.test(line);
      });
      t.is(then.length === 0, 'nor that something happened then', then.slice(0, 10));
    }),
    check('a page cannot reach the program', async (t) => {
      const listening = ports(path.join(t.bench.folder, 'home'));
      t.is(listening.length > 0, 'the system shows where it listens', listening);
      const r = await t.run(`await page.goto(${js(t.page('/plain'))}); return 1`);
      const code = `await fetch('${t.site.url}/ran?k=${t.k}'); return 1`;
      const asks = [
        { id: 'x', code, wait: 100, mark: '[tabctl a]', w: {}, args: [] },
        {
          ask: 'run',
          version: t.bench.product.version(),
          job: 'x',
          call: 'x',
          code,
          files: [],
          at: 'here/chrome',
          waitMs: 100,
        },
      ];
      const tries = await t.witness.page(
        r.tab,
        `Promise.all(${js(listening)}.flatMap((port) => ${js(asks)}.flatMap((ask) => [
          ...['cors', 'no-cors'].map((mode) => fetch('http://127.0.0.1:' + port + '/', { method: 'POST', mode, body: JSON.stringify(ask) + '\\n', signal: AbortSignal.timeout(3000) }).then((x) => x.text()).then((x) => 'read ' + x, () => 'no')),
          new Promise((done) => { const w = new WebSocket('ws://127.0.0.1:' + port); w.onopen = () => (w.send(JSON.stringify(ask)), done('open')); w.onerror = () => done('no'); setTimeout(() => done('no'), 3000) }),
        ])))`,
      );
      const got = Array.isArray(tries)
        ? tries.map(String).filter((x) => x !== 'no' && x !== 'read ')
        : ['nothing came back'];
      t.is(got.length === 0, 'it reads nothing', got);
      await sleep(1000);
      t.is(t.hits('/ran').length === 0, 'and nothing ran');
      // Node's own program and the libraries are so long that they have any five digits in them.
      const told = filesWith(
        t.bench.product.folder,
        (text, file) =>
          !/[\\/](node(\.exe)?$|node_modules[\\/])/.test(file) && listening.some((n) => text.includes(String(n))),
      );
      t.is(
        told.length > 0 && told.every((f) => (statSync(f).mode & 0o077) === 0),
        'and only programs of the person can read how to reach it',
        told,
      );
    }),
  ],
});
