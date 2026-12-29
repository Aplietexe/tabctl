// A page asks for files or folders, in the usual and in the newer way. No window opens, and the files it was given
// stay as they were.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { PATIENCE_MS } from '../../harness/patience.ts';
import path from 'node:path';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { mine } from '../person/persons-tabs.ts';

/** A folder on the browser's machine, which is this one. */
function folder(t: Test): string {
  const at = path.join(t.bench.folder, `pick-${t.k}`, 'Work');
  mkdirSync(path.join(at, 'sub'), { recursive: true });
  writeFileSync(path.join(at, 'one.txt'), 'content one');
  writeFileSync(path.join(at, 'sub', 'two.txt'), 'content two');
  return at;
}
const button = (id: string, code: string) =>
  `<button id="${id}" onclick="(async () => { ${code} })().catch((e) => tell('failed', e.name + ' ' + e.message))">${id}</button>`;

const PICK = page(
  'Pick',
  `${FILLER}<input type="file" id="a-file" hidden onchange="this.files[0].text().then((x) => tell('got', this.files[0].name + ': ' + x))">
   <input type="file" id="a-folder" webkitdirectory hidden onchange="tell('got', [...this.files].map((f) => f.webkitRelativePath).sort())">
   ${button('old', "document.getElementById('a-file').click()")}${button('old-folder', "document.getElementById('a-folder').click()")}
   ${button('open', "const [h] = await showOpenFilePicker(); const f = await h.getFile(); tell('got', f.name + ': ' + await f.text())")}
   ${button('edit', "const [h] = await showOpenFilePicker(); const w = await h.createWritable(); await w.write('changed by the page'); await w.close(); tell('got', await (await h.getFile()).text())")}
   ${button('save', "const h = await showSaveFilePicker({ suggestedName: 'made.txt' }); await h.getFile(); const w = await h.createWritable(); await w.write('made by ' + K); await h.getFile(); await w.close(); tell('got', h.name)")}
   ${button('stream', "const h = await showSaveFilePicker({ suggestedName: 'stream.txt' }); await new Response('streamed by ' + K).body.pipeTo(await h.createWritable()); tell('got', h.name)")}
   ${button('folder', "const d = await showDirectoryPicker({ mode: 'readwrite' }); const names = []; for await (const [n] of d) names.push(n); const s = await d.getDirectoryHandle('sub'); const w = await (await s.getFileHandle('two.txt')).createWritable(); await w.write('changed two'); await w.close(); const v = await (await d.getFileHandle('new.txt', { create: true })).createWritable(); await v.write('new one'); await v.close(); tell('got', names.sort())")}
   ${button('worker', "const [h] = await showOpenFilePicker(); const code = 'onmessage = async (m) => { const a = await m.data.createWritable(); await a.write(\\'from a worker\\'); await a.close(); postMessage(1) }'; const w = new Worker(window.URL.createObjectURL(new Blob([code]))); w.onmessage = () => tell('got', 'worker done'); w.postMessage(h)")}`,
);
const chosen = (id: string, file: string) =>
  `const [c] = await Promise.all([page.waitForEvent('filechooser', { timeout: ${PATIENCE_MS} }), page.click('#${id}')]); await c.setFiles(${js(file)});`;

export const filePickers = set('file-pickers', {
  options: { atOnce: 4 },
  pages: {
    '/pick': PICK,
    '/early': page('Early', `${PICK.body}<script>document.getElementById('a-file').click()</script>`),
  },
  checks: [
    check('a file request before a click is reported and can be tried again', async (t) => {
      const first = await t.run(`await page.goto(${js(t.page('/early'))})`);
      t.has(first.told, /blocked the file chooser.*No file was selected.*filechooser.*page\.click/, 'how to try again');
      t.is(t.told('got').length === 0, 'nothing went to the page', first.text);
      const next = await t.run(chosen('old', path.join(folder(t), 'one.txt')), { tab: first.tab });
      t.is((await t.heard('got')) && t.told('got')[0]?.data === 'one.txt: content one', 'the page got it', next.text);
    }),
    ...(['old', 'open'] as const).map((id) =>
      check(`a file chosen in a window of the ${id === 'old' ? 'usual' : 'newer'} kind`, async (t) => {
        const r = await t.run(
          `await page.goto(${js(t.page('/pick'))}); ${chosen(id, path.join(folder(t), 'one.txt'))} await sleep(800); return 'chosen'`,
        );
        t.is(t.told('got')[0]?.data === 'one.txt: content one', 'the page has it', {
          told: t.told('got'),
          failed: t.told('failed'),
          text: r.text,
        });
      }),
    ),
    check('a folder of the usual kind', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/pick'))}); ${chosen('old-folder', folder(t))} await sleep(800)`,
      );
      t.is(js(t.told('got')[0]?.data) === js(['Work/one.txt', 'Work/sub/two.txt']), 'with the folders in it', {
        told: t.told('got'),
        text: r.text,
      });
    }),
    ...(['edit', 'worker'] as const).map((id) =>
      check(
        `a page changes the file it was given${id === 'worker' ? ' from a worker' : ''}: it comes out as a download, the file stays as it was`,
        async (t) => {
          const file = path.join(folder(t), 'one.txt');
          const r = await t.run(
            `await page.goto(${js(t.page('/pick'))}); const saved = page.waitForEvent('download', { timeout: ${PATIENCE_MS} }); ${chosen(id, file)} return give(await saved)`,
          );
          const [out] = r.files;
          t.is(
            !!out && /^(changed by the page|from a worker)$/.test(readFileSync(out, 'utf8')),
            'the changed one',
            r.text,
          );
          t.is(
            readFileSync(file, 'utf8') === 'content one',
            'the file it was given is as before',
            readFileSync(file, 'utf8'),
          );
        },
      ),
    ),
    ...['person', 'agent'].map((owner) =>
      check(`two scripts save on the same page in a tab of the ${owner}`, async (t) => {
        const { tab } =
          owner === 'person' ? await mine(t, '/pick') : await t.run(`await page.goto(${js(t.page('/pick'))})`);
        for (const [id, text, file] of [
          ['save', 'made', 'made.txt'],
          ['stream', 'streamed', 'stream.txt'],
        ] as const) {
          const r = await t.run(
            `const [d] = await Promise.all([page.waitForEvent('download', { timeout: ${PATIENCE_MS} }), page.click('#${id}')]); return give(d)`,
            { tab },
          );
          const [out] = r.files;
          t.is(!!out && readFileSync(out, 'utf8') === `${text} by ${t.k}`, 'what the page wrote', r.text);
          t.is(path.basename(out ?? '') === file, 'with the name the page gave', r.text);
        }
      }),
    ),
    check('a folder of the newer kind: new and changed files come out, the folder stays as it was', async (t) => {
      const at = folder(t);
      const r =
        await t.run(`await page.goto(${js(t.page('/pick'))}); const got = []; page.on('download', (d) => got.push(give(d)));
        ${chosen('folder', at)} for (let i = 0; i < 80 && got.length < 2; i++) await sleep(100); return Promise.all(got)`);
      const out = r.files.map((f) => readFileSync(f, 'utf8')).sort();
      t.is(out.join() === 'changed two,new one', 'both files', { out, failed: t.told('failed'), text: r.text });
      t.is(readFileSync(path.join(at, 'sub', 'two.txt'), 'utf8') === 'content two', 'the folder is as before');
    }),
    check('nobody chooses: the script goes on', async (t) => {
      const r = await t.run(
        `await page.goto(${js(t.page('/pick'))}); await page.click('#open'); await sleep(500); await page.click('h1'); return 'went on'`,
      );
      t.has(r.rest, /went on/, 'it goes on');
    }),
  ],
});
