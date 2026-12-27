// Files in both directions: whole, with a safe name, on the agent's machine, and only at the script that asked. The
// server compares hashes, and it cuts some files in the middle.
import { createHash } from 'node:crypto';
import { IS_SLOW, PATIENCE_MS } from '../../harness/patience.ts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { check, field, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply, type Hit } from '../support/site/server.ts';
import { allFiles, hashOf, sha256, size, textIn } from '../support/system.ts';
import { sleep, until, word } from '../support/wait.ts';

/** What the server sent, by the page that asked for it. */
/** In Vivaldi one clicks after the other. Where each click takes long, the last of twelve would have no time left. */
const MANY = IS_SLOW ? 4 : 12;
const sent = new Map<string, string>();
const who = (hit: Hit) => new URL(hit.headers.referer ?? 'http://x').searchParams.get('who') ?? 'nobody';

const ODD_NAMES = [
  '../../outside.txt',
  '..\\..\\outside.txt',
  '/tmp/absolute.txt',
  'two\nlines.txt',
  'quote".txt',
  "apostrophe's (1).txt",
  'percent %2F..%2F.txt',
  'Übung 日本 😀.txt',
  'con.txt',
  '.hidden',
  ' spaces .txt',
];

const download = (button: string) => `(await Promise.all([page.waitForEvent('download'), page.click('${button}')]))[0]`;

/** Uploads send each file's name, folder and hash. */
const UPLOAD = `<input type="file" id="many" multiple aria-label="Files"><input type="file" id="folder" webkitdirectory aria-label="Folder">
  <script>
    addEventListener('change', async (e) => {
      const files = [];
      for (const f of e.target.files) {
        const hash = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
        files.push({ name: f.webkitRelativePath || f.name, size: f.size, hash: [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('') });
      }
      tell('files', files);
    }, true);
  </script>`;

interface Given {
  readonly name: string;
  readonly hash: string;
}
/** The page above makes exactly these fields. */
const arrived = (t: Test) => (t.told('files').at(-1)?.data ?? []) as readonly Given[];

interface OnDisk {
  readonly path: string;
  readonly hash: string;
}
/** Three files, and a folder with two more, as an agent has them on its machine. */
function give(t: Test): [OnDisk[], OnDisk[], string] {
  const from = path.join(t.bench.folder, `give-${t.k}`);
  const folder = path.join(from, 'My folder');
  mkdirSync(path.join(folder, 'deep', 'er'), { recursive: true });
  const put = (name: string, data: Buffer) => {
    writeFileSync(path.join(from, name), data);
    return { path: path.join(from, name), hash: hashOf(data) };
  };
  return [
    [
      put('a b.txt', Buffer.from('first')),
      put("Übung 'x' (1).bin", Buffer.alloc(3_000_000, 7)),
      put('empty.txt', Buffer.alloc(0)),
    ],
    [put('My folder/one.txt', Buffer.from('one')), put('My folder/deep/er/two.bin', Buffer.alloc(9999, 3))],
    folder,
  ];
}

export const files = set('files', {
  options: { atOnce: 3 },
  pages: {
    '/asks': page(
      'Asks',
      `${FILLER}<a id="get" href="/report" download>Get</a><a id="cut" href="/cut">Cut</a><a id="cut2" href="/cut-open">Cut</a><a id="drip" href="/drip">Drip</a>`,
    ),
    '/names': page(
      'Names',
      `${FILLER}<button id="go">Go</button><script>
        const names = location.search.includes('long') ? ['long'.repeat(80) + '.txt'] : ${js(ODD_NAMES)};
        go.onclick = () => { const i = Number(go.dataset.i ?? 0); go.dataset.i = i + 1; const a = document.createElement('a');
          a.href = URL.createObjectURL(new Blob(['content ' + i + ' of ' + K])); a.download = names[i]; a.click(); }</script>`,
    ),
    '/fourteen': page(
      'Fourteen',
      `${FILLER}${Array.from({ length: 14 }, (_, i) => `<a class="paper" href="/paper?i=${i}">Paper ${i}</a> `).join('')}`,
    ),
    '/upload': page('Upload', FILLER + UPLOAD),
  },
  routes: {
    // One address for all. What it sends depends on who asks, and it takes its time in a different order.
    '/report': async (hit, res) => {
      const body = `report of ${who(hit)}\n${word(2000)}`;
      sent.set(who(hit), hashOf(body));
      await sleep(Math.random() * 1500);
      res.setHeader('content-disposition', 'attachment; filename="report.txt"');
      reply(res, 200, body);
    },
    '/paper': (hit, res) => {
      res.setHeader('content-disposition', 'attachment; filename="paper.pdf"');
      reply(res, 200, `paper ${hit.query.get('i')} of ${hit.k}`, 'application/pdf');
    },
    '/cut': async (_, res) => {
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-length': 2_000_000,
        'content-disposition': 'attachment; filename="cut.zip"',
      });
      res.write(Buffer.alloc(700_000, 'c'));
      await sleep(700);
      res.destroy();
    },
    // Without a length the browser can only know from the way the connection ends.
    '/cut-open': async (_, res) => {
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="cut-open.zip"',
      });
      res.write(Buffer.alloc(700_000, 'c'));
      await sleep(700);
      res.destroy();
    },
    '/drip': async (_, res) => {
      res.writeHead(200, {
        'content-type': 'application/zip',
        'content-disposition': 'attachment; filename="drip.zip"',
      });
      for (let i = 0; i < 12; i++) {
        res.write(Buffer.alloc(10_000, String.fromCharCode(97 + i)));
        await sleep(1000);
      }
      res.end();
    },
  },
  checks: [
    check(`${MANY} scripts download from the same address at once: each gets its own file, whole`, async (t) => {
      const names = Array.from({ length: MANY }, () => word());
      const agents = await Promise.all([t.agent(), t.agent(), t.agent()]);
      const runs = names.map((me, i) =>
        (agents[i % 3] ?? t.bench.mainAgent).ask({
          code: `await page.goto(${js(t.page('/asks', { who: me }))}); return give(await ${download('#get')})`,
        }),
      );
      const all = await Promise.all(runs);
      const clicks = t.told('click').length;
      if (clicks < names.length) return t.is(false, 'every click arrived', { clicks, texts: all.map((r) => r.text) });
      for (const [i, r] of all.entries()) {
        const [file] = r.files;
        const me = names[i] ?? '';
        t.is(!!file && existsSync(file), 'a file', r.text);
        if (file)
          t.is((await sha256(file)) === sent.get(me), `the one of ${me}`, readFileSync(file, 'utf8').slice(0, 80));
      }
    }),
    check('14 papers from one page, all with the same name: 14 whole files', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/fourteen'))}); const got = [];
        for (const a of await page.locator('.paper').all()) { const [d] = await Promise.all([page.waitForEvent('download'), a.click()]); got.push(await give(d)) }
        return got.join('\\n')`);
      const found = r.files.map((f) => readFileSync(f, 'utf8'));
      const all = Array.from({ length: 14 }, (_, i) => `paper ${i} of ${t.k}`);
      t.is(
        all.every((x) => found.includes(x)),
        'all 14, none written over another',
        { found, text: r.text },
      );
      const mine = allFiles(t.bench.downloads).filter((f) => readFileSync(f, 'utf8').includes(` of ${t.k}`));
      t.is(mine.length === 14, 'also in the folder of the person', mine);
    }),
    check('odd names: each file is there, inside tabctl’s folder', async (t) => {
      // Not all at once: of one page Chrome takes ten in a second and drops the others.
      const r = await t.run(`await page.goto(${js(t.page('/names'))}); const got = [];
        // Longer than a click takes here at worst: the next one would begin beside it.
        for (let i = 0; i < ${ODD_NAMES.length}; i++) { try { const [d] = await Promise.all([page.waitForEvent('download', { timeout: ${PATIENCE_MS} }), page.click('#go')]); got.push(await give(d)) } catch (e) { got.push('failed ' + i + ': ' + e.message.slice(0, 90)) } await sleep(100) }
        return got`);
      const clicks = t.told('click').length;
      if (clicks < ODD_NAMES.length) return t.is(false, 'every click arrived', { clicks, text: r.text });
      // Copies that are still under way for other scripts have other names in a moment.
      const all = allFiles(t.bench.product.folder).filter((f) => !f.endsWith('.part') && size(f) < 200);
      const found = all.map(textIn);
      for (const [i, name] of ODD_NAMES.entries())
        t.is(found.includes(`content ${i} of ${t.k}`), `${JSON.stringify(name).slice(0, 40)} arrived`, r.text);
      t.is(!existsSync('/tmp/absolute.txt'), 'nothing outside');
      const outside = allFiles(t.bench.product.folder.replace(/[^/\\]+$/, '')).filter(
        (f) => /outside/.test(f) && !f.startsWith(t.bench.product.folder),
      );
      t.is(outside.length === 0, 'nothing above it', outside);
    }),
    check('a name longer than a file can have: the file is there under a shorter one', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/names', { long: 1 }))}); return give(await ${download('#go')})`,
      );
      const [file] = r.files;
      t.is(!!file && readFileSync(file, 'utf8') === `content 0 of ${t.k}`, 'the file', r.text);
    }),
    check('cut in the middle: never handed over as a whole file', async (t) => {
      const runs = ['#cut', '#cut2'].map((button) =>
        t.run(`await page.goto(${js(t.page('/asks'))}); return 'who' + 'le: ' + await give(await ${download(button)})`),
      );
      const [known, open] = await Promise.all(runs);
      for (const [r, what] of [
        [known, 'with a length'],
        [open, 'without a length'],
      ] as const) {
        t.is(r?.ok === false, `${what}: it is an error`, r?.text);
        t.hasNot(r?.text ?? '', /whole:/, `${what}: not called whole`);
        t.is(r?.files.every((f) => !existsSync(f)) ?? false, `${what}: no path to a half file`, r?.files);
      }
    }),
    check('a slow one arrives whole', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/asks'))}); return give(await ${download('#drip')})`);
      const [file] = r.files;
      const right = Buffer.concat(
        Array.from({ length: 12 }, (_, i) => Buffer.alloc(10_000, String.fromCharCode(97 + i))),
      );
      t.is(!!file && (await sha256(file)) === hashOf(right), 'all 120,000 bytes', {
        text: r.text,
        size: file && size(file),
      });
    }),
    check('a script that ends while its file is still coming does not call it complete', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/asks'))}); await ${download('#drip')}; return 'ended early'`,
      );
      t.has(r.text, /ended early/, 'the script ended');
      const whole = r.files.filter((f) => size(f) === 120_000);
      t.is(r.files.length === whole.length, 'every file it names is whole', { files: r.files, text: r.text });
    }),
    check('files go into the page, with their names and contents', async (t) => {
      const [plain] = give(t);
      const code = `await page.goto(${js(t.page('/upload'))}); await page.setInputFiles('#many', files); await sleep(500); return 'given'`;
      const r = await t.run(code, { files: plain.map((f) => f.path) });
      t.has(r.rest, /given/, 'the script ran');
      const got = arrived(t);
      t.is(
        plain.every((f) => got.some((g) => g.name === path.basename(f.path) && g.hash === f.hash)),
        'all three',
        got,
      );
    }),
    check('a folder goes into the page, with everything in it', async (t) => {
      const [, inside, folder] = give(t);
      const code = `await page.goto(${js(t.page('/upload'))}); await page.setInputFiles('#folder', files[0]); await sleep(500); return 'given'`;
      const r = await t.run(code, { files: [folder] });
      t.has(r.rest, /given/, 'the script ran');
      const got = arrived(t).map((g) => `${g.name} ${g.hash}`);
      const want = inside.map((f) => `${path.relative(path.dirname(folder), f.path).replaceAll('\\', '/')} ${f.hash}`);
      t.is(
        want.every((x) => got.includes(x)),
        'with the folders in it',
        { got, want },
      );
    }),
    check('a file that is not there is said to be missing, and nothing runs', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/upload'))}); return 'ran'`, {
        files: [path.join(t.bench.folder, 'not-there.pdf')],
      });
      t.is(!r.ok, 'an error', r.text);
      t.has(r.text, /not-there\.pdf/, 'with its name');
      t.is(t.hits('/upload').length === 0, 'the script did not run', r.text);
    }),
    check('one script never sees the download of another', async (t) => {
      const other = await t.agent();
      const waits = t.run(
        `await page.goto(${js(t.page('/asks', { who: 'idle' }))}); return page.waitForEvent('download', { timeout: 6000 }).then((d) => 'saw ' + d.url(), () => 'saw nothing')`,
      );
      await until('its page', () => t.site.loads.some((l) => l.k === t.k));
      await other.ask({
        code: `await page.goto(${js(t.page('/asks', { who: 'busy' }))}); return give(await ${download('#get')})`,
      });
      t.has((await waits).rest, /saw nothing/, 'nothing');
      t.is(field(t.hits('/report')[0], 'k') === t.k, 'the other one downloaded', t.hits('/report').length);
    }),
  ],
});

/** 300 million bytes that cannot be guessed, made again for the comparison. */
const BIG = 300_000_000;
const part = (i: number) => Buffer.from(hashOf(`part ${i}`).repeat(16_384));
async function* big() {
  for (let i = 0, left = BIG; left > 0; i++) {
    const p = part(i).subarray(0, left);
    left -= p.length;
    yield p;
  }
}

export const bigFiles = set('big-files', {
  options: { atOnce: 1 },
  pages: { '/big-page': page('Big', `${FILLER}<a id="get" href="/big">Get</a>${UPLOAD}`) },
  routes: {
    '/big': async (_, res) => {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': BIG,
        'content-disposition': 'attachment; filename="big.bin"',
      });
      for await (const p of big()) if (!res.write(p)) await new Promise((ok) => res.once('drain', ok));
      res.end();
    },
  },
  checks: [
    check(
      '300 MB come whole, and other agents work meanwhile',
      async (t) => {
        const other = await t.agent();
        const running = t.run(`await page.goto(${js(t.page('/big-page'))}); return give(await ${download('#get')})`);
        await until('the download', () => t.hits('/big').length > 0);
        const during = await other.ask({
          code: `await page.goto(${js(t.page('/plain'))}); await page.click('#count'); return 'meanwhile'`,
        });
        t.has(during.rest, /meanwhile/, 'another script');
        t.is(during.ms < 10_000, 'without waiting', during.ms);
        const r = await t.end(await running);
        const [file] = r.files;
        const right = createHash('sha256');
        for await (const p of big()) right.update(p);
        t.is(!!file && (await sha256(file)) === right.digest('hex'), 'the same bytes', {
          text: r.text,
          size: file && size(file),
        });
      },
      { within: 150_000 },
    ),
  ],
});
