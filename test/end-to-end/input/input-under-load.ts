// No click and no text is lost while many other tabs are busy. It would happen once in hundreds of times, so hundreds
// are made, and the pages count them.
import type { Said } from '../support/agent.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';

const [AGENTS, PAGES] = [12, 8];

const running = (r: Said) => (r.running ? /[\w.-]+\/(?:chrome|vivaldi)[^\s"']*\/job-\w+/.exec(r.text)?.[0] : undefined);

/** `one` opens the page at `address` as `p`, `end` is done with it. */
async function count(t: Test, one: string, end: string): Promise<void> {
  const code = (n: number) => `const failed = [];
      for (let i = 0; i < ${PAGES}; i++) try {
        const address = ${js(t.page('/acts'))} + '&here=${n}.' + i;
        ${one}
        await p.fill('#note', 'text'); await p.click('#one'); await p.click('#two');
        ${end}
      } catch (e) { failed.push('${n}.' + i + ' ' + e.message.split('\\n')[0]) }
      return failed`;
  const work = Array.from({ length: AGENTS }, async (_, n) => {
    const agent = await t.agent();
    let said = await agent.ask({ code: code(n) });
    // On a busy computer it takes longer than the 50 seconds after which an answer comes in any case.
    for (let job = running(said); job; job = running(said)) said = await agent.ask({ job });
    return said;
  });
  const all = await Promise.all(work);
  t.is(
    all.every((r) => r.ok),
    'every script ran to its end',
    all.filter((r) => !r.ok).map((r) => r.text),
  );
  const failed = all.flatMap((r) => [...r.rest.matchAll(/(\d+\.\d+) [^"\n]+/g)].map(([line]) => line));
  t.is(failed.length === 0, `${failed.length} pages failed`, failed);
  const told = t.told('acted').map((x) => String(x.data));
  const wrong = Array.from({ length: AGENTS * PAGES }, (_, i) => `${i % AGENTS}.${Math.floor(i / AGENTS)}`)
    .filter((here) => !failed.some((f) => f.startsWith(`${here} `)))
    .flatMap((here) => ['text', 'one', 'two'].map((what) => `${here} ${what}`))
    .map((act) => ({ act, times: told.filter((x) => x === act).length }))
    .filter(({ times }) => times !== 1);
  t.is(wrong.length === 0, `${wrong.length} of ${AGENTS * PAGES * 3} did not arrive once`, wrong);
}

/** In each round two on the first button and one on the other. */
function eachOnce(t: Test, rounds: number): void {
  const told = t.told('acted').map((x) => String(x.data));
  const [one, two] = ['one', 'two'].map((what) => told.filter((x) => x === `both ${what}`).length);
  t.is(one === 2 * rounds && two === rounds, 'each click once', [one, two]);
}

export const inputUnderLoad = set('input-under-load', {
  options: { atOnce: 1 },
  pages: {
    '/acts': (hit) =>
      page(
        'Acts',
        `${FILLER}<input id="note" aria-label="Note"><button id="one">One</button><button id="two">Two</button>
         <script>const HERE = ${js(hit.query.get('here') ?? '')};
           addEventListener('click', (e) => tell('acted', HERE + ' ' + e.target.id), true);
           addEventListener('input', (e) => tell('acted', HERE + ' ' + e.target.value), true)</script>`,
      ),
  },
  checks: [
    // The first one here, because a click of another kind can bring along what these need.
    check('clicks at once on elements that a script has at hand: each arrives once', async (t) => {
      const rounds = 12;
      const r = await t.run(`await page.goto(${js(t.page('/acts'))} + '&here=both');
        const [one, two] = await page.$$('button');
        for (let i = 0; i < ${rounds}; i++) await Promise.all([one.click(), two.click(), one.click()]);
        return 'done'`);
      t.has(r.text, /done/, 'the script ran to its end');
      eachOnce(t, rounds);
    }),
    check(
      'each click and text that is said to be done has arrived once, on pages loaded one after the other',
      (t) => count(t, 'const p = page; await p.goto(address);', ''),
      { within: 120_000 },
    ),
    check(
      'each click and text that is said to be done has arrived once, on pages in new tabs',
      (t) => count(t, 'const p = await open(address);', 'await p.close();'),
      { within: 170_000 },
    ),
    check('clicks that a script gives to one page at once: each arrives once', async (t) => {
      const rounds = 12;
      const r = await t.run(`await page.goto(${js(t.page('/acts'))} + '&here=both');
        for (let i = 0; i < ${rounds}; i++) await Promise.all([page.click('#one'), page.click('#two'), page.click('#one')]);
        return 'done'`);
      t.has(r.text, /done/, 'the script ran to its end');
      eachOnce(t, rounds);
    }),
  ],
});
