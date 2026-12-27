// Long answers, large pages and many tabs. An answer has a fixed maximum, and reading takes as long as the page is.
import { readFileSync } from 'node:fs';
import { check, js, set, type Test } from '../support/checks.ts';
import { page } from '../support/site/kit.ts';
import { until } from '../support/wait.ts';

const ROWS = (n: number) =>
  page(
    'Rows',
    `<table>${Array.from({ length: n }, (_, i) => `<tr><td>Item ${i}<td>${i * 7}<td><a href="#${i}">open ${i}</a></tr>`).join('')}</table>`,
  );

/** Milliseconds that one `look` takes, measured inside the script: the middle one of several. */
async function lookTakes(t: Test, tab: string, times = 7): Promise<number> {
  const r = await t.run(
    `const l = []; for (let i = 0; i < ${times}; i++) { const at = performance.now(); await look(page); l.push(performance.now() - at) } return 'took ' + l.sort((a, b) => a - b)[${Math.floor(times / 2)}]`,
    { tab },
  );
  return Number(/took ([\d.]+)/.exec(r.rest)?.[1] ?? Number.NaN);
}

export const answerSize = set('answer-size', {
  options: { atOnce: 1, quiet: true },
  pages: { '/rows': (hit) => ROWS(Number(hit.query.get('n'))) },
  checks: [
    check('above 20,000 characters: the start, the end, and a file with all of it', async (t) => {
      const make = `Array.from({ length: 9000 }, (_, i) => 'row ' + i + ' of the long answer ü€').join('\\n')`;
      const r = await t.run(`return ${make}`);
      t.is(r.text.length < 21_500, 'a fixed maximum', r.text.length);
      t.is(/row 0 of/.test(r.rest) && /row 8999 of/.test(r.rest), 'the start and the end', r.rest.slice(0, 200));
      const [file] = r.files;
      const whole = Array.from({ length: 9000 }, (_, i) => `row ${i} of the long answer ü€`).join('\n');
      t.is(!!file && readFileSync(file, 'utf8').includes(whole), 'the file has all of it', { file, told: r.told });
      const short = await t.run(`return 'x'.repeat(19_000)`);
      t.is(short.rest.includes('x'.repeat(19_000)) && short.files.length === 0, '19,000 come whole');
      const notes = await t.run(
        `for (let i = 0; i < 9000; i++) log('note ' + i + ' of many'); throw new Error('E'.repeat(90_000))`,
      );
      t.is(notes.text.length < 21_500, 'the same for notes and errors', notes.text.length);
    }),
    check('an answer does not grow with the page', async (t) => {
      const lengths: number[] = [];
      for (const n of [1000, 30_000]) {
        const r = await t.run(`await page.goto(${js(t.page('/rows', { n }))}); return look(page)`);
        lengths.push(r.text.length);
      }
      t.is(
        lengths.every((l) => l < 21_500),
        'a fixed maximum',
        lengths,
      );
    }),
    check(
      'reading takes as long as the page is, and no longer with many tabs open',
      async (t) => {
        const [small, large] = await Promise.all(
          [1000, 10_000].map((n) => t.run(`await page.goto(${js(t.page('/rows', { n }))}); return 1`)),
        );
        if (!small || !large) return;
        await lookTakes(t, small.tab, 3);
        const [one, ten] = [await lookTakes(t, small.tab), await lookTakes(t, large.tab, 3)];
        t.is(ten < one * 25 + 100, 'ten times the page is not a hundred times the work', { one, ten });
        const open = await t.run(
          `for (let i = 0; i < 40; i += 8) await Promise.all(Array.from({ length: 8 }, async () => { const p = await open(${js(t.page('/rows', { n: 1000 }))}); await look(p) })); return 1`,
        );
        await until('the tabs', async () => (await t.witness.tabs()).filter((x) => x.url.includes(t.k)).length >= 42);
        const many = await lookTakes(t, small.tab);
        t.is(open.ok && many < one * 1.7 + 30, 'as long with 40 more tabs', { one, many });
      },
      { within: 120_000 },
    ),
  ],
});
