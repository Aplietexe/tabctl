// A browser on another machine: scripts, files, jobs, a connection that breaks, and updates. The second machine is
// this one with other folders, reached through support/relay.ts in place of SSH.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Machine } from '../support/bench.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { page } from '../support/site/kit.ts';
import { hashOf } from '../support/system.ts';
import { sleep, until, word } from '../support/wait.ts';
import { wordsOf } from '../support/pdf.ts';
import { countOf } from './updates.ts';

let started: Promise<Machine> | undefined;
const far = (t: Test) => (started ??= t.bench.startMachine('far', t.page('/person')));
const ON_FAR = { on: 'far/chrome' };
const counted = (m: Machine) => ({ there: m.relay.lines('there').length, back: m.relay.lines('back').length });

const pages = {
  '/ticket': page(
    'Ticket',
    `<h1 id="whose"></h1><button id="print" onclick="print()">Print</button><script>whose.textContent = 'Ticket of ' + K</script>`,
  ),
  '/files': page(
    'Files',
    `<input id="in" type="file" onchange="in_()"><a id="get" href="/file">File</a><script>const in_ = async () => { const f = document.getElementById('in').files[0]; const h = await crypto.subtle.digest('SHA-256', await f.arrayBuffer());
      tell('got', [f.name, Array.from(new Uint8Array(h), (x) => x.toString(16).padStart(2, '0')).join('')]) }</script>`,
  ),
};

/** One script while the connection breaks. It must be neither lost nor run twice, and the agent must know how to go on. */
async function cut(t: Test, way: 'there' | 'back'): Promise<void> {
  const m = await far(t);
  await t.run('return 1', ON_FAR);
  const id = word();
  m.relay.cutAt(way, `${way}-${id}`);
  const code = `/* there-${id} */ await fetch(${js(`${t.site.url}/ran?k=${t.k}`)}); await sleep(1500); return ['back', '${id}'].join('-')`;
  const said = await t.run(code, ON_FAR);
  t.is(m.relay.wasCut, 'the connection broke at that line');
  if (new RegExp(`back-${id}`).test(said.rest))
    return t.is(t.hits('/ran').length === 1, 'the answer came all the same');
  t.is(!said.ok, 'the agent is told', said.text);
  const job = /far\/chrome\/job-\w+/.exec(said.told)?.[0] ?? '';
  t.is(job !== '', 'with the name of the job', said.text);
  const later = await (await t.agent()).ask({ job });
  t.has(later.rest, new RegExp(`back-${id}`), 'which gives the answer, also to another agent');
  t.is(t.hits('/ran').length === 1, 'it ran once', t.hits('/ran').length);
}

export const otherMachine = set('other-machine', {
  options: { atOnce: 1 },
  pages,
  routes: {
    '/file': (hit, res) => {
      res.setHeader('content-disposition', 'attachment; filename="from far.txt"');
      res.end(`made there for ${hit.k}`);
    },
  },
  checks: [
    check('a script runs in the browser there, and the tab’s name leads back', async (t) => {
      const m = await far(t);
      const r = await t.run(
        `await page.goto(${js(t.page('/plain'))}); await page.click('#count'); return 'hi'`,
        ON_FAR,
      );
      t.is(r.tab.startsWith('far/'), 'the machine is part of the name', r.told);
      t.is((await m.witness.tab(r.tab))?.url === t.page('/plain'), 'its browser has that tab', r.told);
      t.is(!(await t.witness.tabs()).some((x) => x.url.includes(t.k)), 'the one here does not');
      const next = await t.run(`await page.click('#count'); return page.innerText('#out')`, { tab: r.tab });
      t.has(next.rest, /\b2\b/, 'the next script continues there');
      const here = await t.run(`await page.goto(${js(t.page('/plain'))}); return 1`);
      t.is(here.tab.startsWith('here/'), 'without a name, the browser here', here.told);
    }),
    check('one request and one answer for each call, however many steps', async (t) => {
      const m = await far(t);
      const first = await t.run(`await page.goto(${js(t.page('/plain'))}); return 1`, ON_FAR);
      const before = counted(m);
      const r = await t.run(
        `await page.click('#count'); let n = 0; for (let i = 0; i < 40; i++) n += (await page.innerText('h1')).length; await look(page); return n`,
        { tab: first.tab },
      );
      const after = counted(m);
      t.has(r.rest, /\b200\b/, '40 steps');
      t.is(after.there - before.there === 1 && after.back - before.back === 1, 'one line each way', { before, after });
      const start = Date.now();
      await t.run('return 1', { tab: first.tab });
      t.is(Date.now() - start < 3000, 'the connection is kept open', Date.now() - start);
    }),
    check('files both ways, complete, at the agent’s machine', async (t) => {
      const m = await far(t);
      const mine = path.join(t.bench.folder, `to far ${t.k}.txt`);
      const text = `taken along ${t.k} ü€😀 `.repeat(40_000);
      writeFileSync(mine, text);
      const before = counted(m);
      const r = await t.run(
        `await page.goto(${js(t.page('/files'))}); await page.setInputFiles('#in', files[0]); const [d] = await Promise.all([page.waitForEvent('download'), page.click('#get')]); return give(d)`,
        { ...ON_FAR, files: [mine] },
      );
      t.is(await t.heard('got'), 'the file arrived in the page', r.text);
      const [got] = t.told('got');
      const [name, hash] = Array.isArray(got?.data) ? got.data.map(String) : [];
      t.is(name === path.basename(mine) && hash === hashOf(text), 'with its name and every byte', name);
      const [back] = r.files;
      t.is(
        !!back && existsSync(back) && readFileSync(back, 'utf8') === `made there for ${t.k}`,
        'and one came back',
        r.text,
      );
      t.is(!!back?.startsWith(t.bench.product.folder), 'into the folder of the machine the agent is on', back);
      // Pieces of 100 kB or more and a few messages around them. One for each kilobyte would be slow.
      const most = Math.ceil(Buffer.byteLength(text) / 100_000) + 6;
      t.is(counted(m).there - before.there <= most, 'in few messages', { most, before, after: counted(m) });
    }),
    check('what a page prints there is at the agent’s machine, and named where it is here', async (t) => {
      await far(t);
      const r = await t.run(
        `await page.goto(${js(t.page('/ticket'))}); await page.click('#print'); return 'done'`,
        ON_FAR,
      );
      t.has(r.told, /printed/, 'it says that the page printed');
      const [pdf, ...more] = r.files;
      t.is(
        !!pdf?.startsWith(t.bench.product.folder) && existsSync(pdf),
        'the PDF is on the machine of the agent',
        r.text,
      );
      t.is(!more.length, 'and no other file is named', r.files);
      if (pdf && existsSync(pdf)) t.has(wordsOf(pdf), new RegExp(`Ticket of ${t.k}`), 'with what the page showed');
    }),
    check('the connection breaks once the script is there', (t) => cut(t, 'there')),
    check('the connection breaks as the answer comes', (t) => cut(t, 'back')),
    check('a job there: notes so far, listed here, stopped from here', async (t) => {
      await far(t);
      const agent = await t.agent();
      const said = agent.tryTo({
        ...ON_FAR,
        code: `log('note one'); await fetch(${js(`${t.site.url}/ran?k=${t.k}`)}); await sleep(50_000); return 'the end'`,
      });
      await until('it to run', () => t.hits('/ran').length > 0);
      const list = await t.ask({ job: 'list', ...ON_FAR });
      const job = list.listedJobs.find((name) => name.startsWith('far/')) ?? '';
      t.is(job !== '', 'the list names it', list.text);
      const stopped = await t.ask({ stop: job });
      t.has(stopped.text, /stopped|ended/i, 'stopped');
      const r = await said;
      t.is(typeof r !== 'string' && /note one/.test(r.text) && !/the end/.test(r.rest), 'its agent has the note', r);
    }),
    check('a machine that is off: told within seconds, with the others there are', async (t) => {
      const m = await far(t);
      m.relay.turn(false);
      m.relay.cutAt('there', 'the connection ends here');
      await t.run(`/* the connection ends here */ return 1`, ON_FAR);
      const start = Date.now();
      const r = await t.run('return 1', ON_FAR);
      t.is(!r.ok && Date.now() - start < 15_000, 'refused soon', { ms: Date.now() - start, text: r.text });
      t.has(r.told, /far/, 'which one');
      t.has(r.told, /here/, 'and which others there are');
      m.relay.turn(true);
      await until('the machine to be back', async () => (await t.run('return 1', ON_FAR)).ok, undefined, 500);
    }),
  ],
});

export const updatesOnTwoMachines = set('updates-on-two-machines', {
  options: { atOnce: 1 },
  checks: [
    check(
      'both switch, or none does; one that is off is left behind and says so',
      async (t) => {
        const m = await far(t);
        const { product } = t.bench;
        const versions = () => [product.version(), m.product.version()].map(countOf);
        const start = countOf(product.version());
        const inScript = (n: string) =>
          `await fetch(${js(`${t.site.url}/ran?k=${t.k}&n=${n}`)}); return 'ran in ' + ${product.versionInScript}`;
        const tab = await t.run(`await page.goto(${js(t.page('/plain'))}); store.n = 41; return 1`, ON_FAR);

        const long = t.run(`log('sending part 3'); await sleep(40_000); return 'the long one ended'`, ON_FAR);
        await sleep(2000);
        const refused = await product.update();
        t.is(!refused.ok && versions().every((v) => v === start), 'busy there: nothing changes on either', {
          refused,
          versions: versions(),
        });
        t.has(refused.text, /far\/chrome\/job-\w+/, 'the job is named');
        t.has((await long).rest, /the long one ended/, 'and goes on');

        const running = t.run(`await sleep(3000); ${inScript('running')}`, ON_FAR);
        await sleep(1000);
        const update = product.update();
        await sleep(500);
        const names = Array.from({ length: 12 }, (_, i) => `n${i}`);
        const said = await Promise.all(
          names.map(async (n, i) => (await sleep(i * 500), t.run(inScript(n), i % 2 ? ON_FAR : {}))),
        );
        const done = await update;
        const next = start + 1;
        t.is(done.ok && versions().every((v) => v === next), 'then both switch', { done, versions: versions() });
        t.has(
          (await running).rest,
          new RegExp(`ran in ([\\d.]+\\.)?${start}\\b`),
          'what ran finished in the old version',
        );
        const counts = names.map((n) => t.hits('/ran').filter((h) => h.query.get('n') === n).length);
        t.is(
          counts.every((c) => c === 1),
          'each script sent meanwhile ran once',
          { counts, said: said.map((r) => r.text) },
        );
        t.has((await t.run('return store.n + 1', { tab: tab.tab })).rest, /\b42\b/, 'tabs and store stayed');

        const kept = await t.run(`log('a note'); return 'an answer from before'`, ON_FAR);
        const list = await t.ask({ job: 'list', ...ON_FAR });
        m.relay.turn(false);
        m.relay.cutAt('there', 'the connection ends here');
        await t.run(`/* the connection ends here */ return 1`, ON_FAR);
        const behind = await product.update();
        t.is(versions().join() === [next + 1, next].join(), 'one that is off stays behind', {
          behind,
          versions: versions(),
        });
        t.has(behind.text, /far/, 'which is said');
        m.relay.turn(true);
        const at = Date.now();
        const old = await t.run(inScript('behind'), ON_FAR);
        t.is(
          !old.ok && t.hits('/ran').every((h) => h.query.get('n') !== 'behind'),
          'a script sent to it does not run',
          old.text,
        );
        t.is(Date.now() - at < 15_000, 'which is said in time', Date.now() - at);
        t.has(old.told, /version|update/i, 'and why');
        const job = list.listedJobs.find((name) => name.startsWith('far/')) ?? '';
        const collected = await t.ask({ job });
        t.is(kept.ok && collected.ok, 'jobs can be collected between the two versions', {
          list: list.text,
          collected: collected.text,
        });
        t.has((await t.ask({ job: 'list', ...ON_FAR })).text, /far\/chrome\/job-\w+/, 'and listed');
        const repaired = await product.update();
        t.is(repaired.ok && new Set(versions()).size === 1, 'the same command brings it back', {
          repaired,
          versions: versions(),
        });
        const works = await until(
          'it to work',
          async () => {
            const r = await t.run(inScript('after'), ON_FAR);
            return r.ok && r;
          },
          30_000,
          500,
        );
        t.is(works.ok, 'and it works');
      },
      { within: 240_000 },
    ),
  ],
});
