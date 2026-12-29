// References such as e14, long after an agent got them. They lead to the same element or to none, and never to another
// one.
import { SOON_MS } from '../../harness/patience.ts';
import { check, js, set } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { until } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';

const button = (word: string, extra = '') => `<button onclick="tell('acted', '${word}')" ${extra}>${word}</button>`;
const refOf = (text: string, word: string) =>
  new RegExp(`button "${word}"[^\\n]{0,4}?((?:f\\d+)?e\\d+)`).exec(text)?.[1] ?? 'none';
const refsIn = (text: string) => [...text.matchAll(/\b(?:f\d+)?e\d+\b/g)].map(([ref]) => ref);
const click = (ref: string, ms = SOON_MS) => `await page.locator('aria-ref=${ref}').click({ timeout: ${ms} })`;

export const references = set('references', {
  options: { atOnce: 1 },
  pages: {
    '/parts': page(
      'Parts',
      `${FILLER}<div id="first"></div>${button('ONE')}${button('TWO', 'id="two"')}<div id="part"></div>
       <iframe srcdoc="<button onclick=&quot;parent.tell('acted', 'FRAMED')&quot;>FRAMED</button>" width="200" height="50"></iframe>
       <script>window.tell = tell; const r = part.attachShadow({ mode: 'closed' }); r.innerHTML = '<button>CLOSED</button>';
         r.querySelector('button').onclick = () => tell('acted', 'CLOSED')</script>`,
    ),
  },
  checks: [
    check(
      'after the tab was let go, what an agent has seen leads to the same element, and nothing else does',
      async (t) => {
        const seen = await t.run(`await page.goto(${js(t.page('/parts'))}); return look(page)`);
        const words = ['ONE', 'TWO', 'CLOSED', 'FRAMED'];
        const refs = words.map((word) => refOf(seen.rest, word));
        t.is(!refs.includes('none'), 'all have a reference', seen.rest);
        const isLetGo = async () => !(await t.witness.connected()).includes(numberOf(seen.tab));
        await until('the tab to be let go', isLetGo, 100_000, 1000);
        // What comes before all others, so that whoever counts anew gives it the first number.
        await t.witness.page(
          numberOf(seen.tab),
          `first.innerHTML = '<button onclick="tell(\\'acted\\', \\'NEW\\')">NEW</button>'; two.remove(); 1`,
        );

        const [one, , closed, framed] = refs.map((ref) => click(ref));
        const two = click(refs[1] ?? '', 2_500);
        const back = await t.run(
          `${one}; ${closed}; ${framed}; const gone = await (async () => { ${two} })().then(() => 'clicked', () => 'refused'); return [gone, await look(page)]`,
          { tab: seen.tab },
        );
        t.has(back.rest, /refused/, 'the one that is gone says so');
        const acted = t.told('acted').map(({ data }) => data);
        t.is(JSON.stringify(acted) === JSON.stringify(['ONE', 'CLOSED', 'FRAMED']), 'each click hit its own', {
          acted,
          back: back.text,
        });
        const now = refOf(back.rest, 'NEW');
        t.is(now !== 'none' && !refs.includes(now), 'what is new has a number of its own', { now, refs });
      },
      { within: 150_000 },
    ),
    check('a page that is loaded again: an old number means nothing there', async (t) => {
      const seen = await t.run(`await page.goto(${js(t.page('/parts'))}); return look(page)`);
      const again = await t.run(`await page.reload(); return look(page)`, { tab: seen.tab });
      const [old, fresh] = [refsIn(seen.rest), refsIn(again.rest)];
      t.is(old.length > 0 && fresh.length > 0 && !fresh.some((ref) => old.includes(ref)), 'all numbers are new', {
        old,
        fresh,
      });
      const r = await t.run(`${click(refOf(seen.rest, 'ONE'), 2_500)}; return 'clicked'`, { tab: seen.tab });
      t.is(!r.ok && t.told('acted').length === 0, 'and nothing was clicked', r.text);
      const frame = await t.run(click(refOf(seen.rest, 'FRAMED')), { tab: seen.tab });
      t.has(frame.rest, /Invalid frame in aria-ref selector.*look\(page\)/, 'how to get a new frame reference');
      t.is(!frame.ok && t.told('acted').length === 0, 'no other frame was clicked', frame.text);
    }),
  ],
});
