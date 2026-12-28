// The system types real keys into the person's page, one every 25 ms, while an agent works. No key lands in the
// agent's page, and none of the agent's text in theirs.
import { IS_SLOW } from '../../harness/patience.ts';
import { check, field, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { sleep, until } from '../support/wait.ts';

/** Milliseconds from one key of the person to the next. */
const EVERY = 25;
const ABC = 'abcdefghijklmnopqrstuvwxyz';
/** Agents only ever type capitals here, the person only small letters. */
const FORM = page(
  'Form',
  `${FILLER}<input id="name" aria-label="Name"><input type="checkbox" id="gift" aria-label="Gift"><button id="go" onclick="say(++n)">Go</button>
   <select id="size" aria-label="Size"><option>S</option><option>L</option></select>
   <a id="link" target="_blank" href="/form">Another tab</a><button id="pop" onclick="open('/form', '', 'width=300,height=300')">Pop-up</button><script>let n = 0</script>`,
);

interface Outcome {
  readonly pressed: number;
  /** Which presses did not arrive: how many. */
  readonly lost: number;
  /** Letters in the person's field that they did not type. */
  readonly strange: string;
  /** How long the person's page was without the keyboard, each time, in ms. On a slow computer that is longer than a key. */
  readonly away: readonly number[];
  readonly outside: readonly number[];
  /** At the end: the window in front, and whether and where the person's page has the keyboard. */
  readonly keyboard: unknown;
  readonly text: string;
  readonly done: number;
}

/** The fewest lost and strange letters that explain what arrived: the rest is the longest that both have in common. */
export function compare(typed: string, arrived: string): { lost: number; strange: string } {
  /** How many letters have in common, in order, what follows from `i` in one and from `j` in the other. */
  const at = (i: number, j: number): number => i * (arrived.length + 1) + j;
  const table = new Uint16Array(at(typed.length + 1, 0));
  const common = (i: number, j: number): number => table[at(i, j)] ?? 0;
  for (let i = typed.length - 1; i >= 0; i--)
    for (let j = arrived.length - 1; j >= 0; j--)
      table[at(i, j)] =
        typed[i] === arrived[j] ? common(i + 1, j + 1) + 1 : Math.max(common(i + 1, j), common(i, j + 1));
  let strange = '';
  for (let [i, j] = [0, 0]; j < arrived.length;)
    if (typed[i] === arrived[j]) [i, j] = [i + 1, j + 1];
    else if (i < typed.length && common(i + 1, j) >= common(i, j + 1)) i++;
    else strange += arrived[j++];
  return { lost: typed.length - (arrived.length - strange.length), strange };
}

/** The person types into their own tab in front; `code` runs in a loop until it has gone on for about 8 seconds. */
async function whileTyping(t: Test, code: string, tab: string): Promise<Outcome> {
  const { display } = t.bench;
  if (!display) throw new Error('this needs a screen');
  const mine = (await t.witness.tabs()).find((x) => /k=start/.test(x.url));
  if (!mine) throw new Error('the tab of the person is gone');
  await t.witness.browser(`chrome.tabs.update(${mine.id}, { active: true }).then(() => 0)`);
  await t.witness.page(
    mine.id,
    `mine.value = ''; mine.focus(); mine.onkeyup = () => { mine.onkeyup = null }; globalThis.away = []; globalThis.left = 0;
     onblur = () => { left = performance.now() }; onfocus = () => { if (left) away.push(Math.round(performance.now() - left)); left = 0 }; 0`,
  );
  const { windowId } = mine;
  await t.witness.browser(`chrome.windows.update(${windowId}, { focused: true }).then(() => 0)`);
  await until('a real key to reach the person’s field', async () => {
    await display.xdotool('key', 'End');
    return t.witness.page(mine.id, 'mine.onkeyup === null && document.hasFocus() && document.activeElement === mine');
  });
  const front = Number(await display.xdotool('getactivewindow'));
  const running = t.run(
    `let done = 0; const end = Date.now() + 8000; while (Date.now() < end) { ${code}; done++; await sleep(60) } return 'done ' + done`,
    { tab },
  );
  const text = Array.from({ length: 900 }, () => ABC[Math.floor(Math.random() * 26)]).join('');
  // On Ubuntu, xdotool type sends a key every half of its --delay.
  const since = display.focus.length;
  const typing = display.type(text, 2 * EVERY);
  const r = await running;
  const pressed = await typing.stop();
  const outside: number[] = [];
  let left = 0;
  for (const { window, at } of display.focus.slice(since)) {
    if (window !== front) left ||= at;
    else if (left) {
      outside.push(at - left);
      left = 0;
    }
  }
  await sleep(300);
  const arrived = String(await t.witness.page(mine.id, 'mine.value'));
  return {
    pressed: pressed.length,
    ...compare(pressed, arrived),
    away: (await t.witness.page(mine.id, 'away')) as readonly number[],
    outside,
    keyboard: [
      await display.inFront(),
      await t.witness.page(mine.id, '[document.hasFocus(), document.activeElement.id]'),
    ],
    text: r.text,
    done: Number(/done (\d+)/.exec(r.rest)?.[1] ?? 0),
  };
}

/** Keys that landed in a page an agent used: small letters are only ever the person's. */
const strays = (t: Test) =>
  t.site.told.filter((x) => x.k === t.k && x.what === 'key' && /^[a-z]$/.test(String(field(x.data, 'key'))));

/**
 * SPEC.md, "What you may notice": a pop-up takes the focus for 2 to 12 ms, and up to 0.1 s on a slow computer. The keys of
 * that time are gone, and one more each time, because a key goes down and up. Any other loss is a fault.
 */
const LONGEST = IS_SLOW ? 1_500 : 100;
const whileAway = ({ away, outside }: Outcome): number => {
  const elapsed = (times: readonly number[]) => times.reduce((sum, ms) => sum + ms, 0);
  if (Math.max(...away, ...outside) > LONGEST) return 0;
  return away.length + Math.max(elapsed(away), IS_SLOW ? elapsed(outside) : 0) / EVERY;
};
const POPS = (id: string) =>
  `const [p] = await Promise.all([page.waitForEvent('popup'), page.click('${id}')]); await p.close()`;
const KINDS: { name: string; code: string; allowed: (o: Outcome) => number }[] = [
  {
    name: 'fills in, ticks and chooses',
    code: `await page.fill('#name', 'AGENT' + done); await page.setChecked('#gift', done % 2 === 0); await page.selectOption('#size', 'L')`,
    allowed: () => 0,
  },
  {
    name: 'clicks and types',
    code: `await page.click('#name'); await page.keyboard.type('AG'); await page.click('#go')`,
    allowed: () => 0,
  },
  { name: 'loads pages', code: `await page.reload(); await page.click('#go')`, allowed: () => 0 },
  {
    name: 'takes pictures and reads',
    code: `await page.screenshot({ type: 'jpeg' }); await look(page)`,
    allowed: () => 0,
  },
  // In Vivaldi a new tab may come over what is in use for up to 0.25 s, but only if that is another app.
  { name: 'opens tabs from a page', code: POPS('#link'), allowed: whileAway },
  { name: 'opens pop-up windows', code: POPS('#pop'), allowed: whileAway },
];

const judge = (t: Test, o: Outcome, allowed: number) => {
  t.is(o.done >= (IS_SLOW ? 1 : 5), 'the agent did something', o);
  t.is(o.pressed > 150, 'the person typed', o);
  t.is(o.strange === '', 'nothing else is in the person’s field', o);
  t.is(o.lost <= allowed, `at most ${allowed} keys lost`, o);
  if (allowed === 0) t.is(strays(t).length === 0, 'none landed in a page of the agent', strays(t));
};

export const typing = set('typing', {
  options: { atOnce: 1, quiet: true },
  pages: { '/form': FORM },
  checks: KINDS.map(({ name, code, allowed }) =>
    check(`the person types while an agent ${name} in its own tab`, async (t) => {
      const opened = await t.run(`await page.goto(${js(t.page('/form'))}); return 1`);
      t.is(opened.ok, 'the agent opened its page', opened.text);
      const o = await whileTyping(t, code, opened.tab);
      judge(t, o, allowed(o));
    }),
  ),
});

/** In the person's Vivaldi tabs a click or a key has the keyboard for about 3 ms, so one in eight comes at the time of a key. Three times that is
 *  allowed here. */
const PER_CLICK = 0.36;
/** Where processes stand still, a click has the keyboard for as long as they do. */
const forClicks = (t: Test, o: Outcome, clicks: number): number =>
  t.kind === 'chrome' ? 0 : IS_SLOW ? whileAway(o) : PER_CLICK * o.done * clicks;

/** A tab of the person that is not in front. */
async function another(t: Test): Promise<string> {
  await t.witness.open(t.page('/form'), { active: false });
  return (await t.run(`return (await tabs()).find((x) => x.url.includes(${js(t.k)})).id`)).rest.trim();
}

export const typingInPersonsTabs = set('typing-in-persons-tabs', {
  options: { atOnce: 1, quiet: true },
  pages: { '/form': FORM },
  checks: [
    check('the person types while an agent fills in another of their tabs', async (t) => {
      const o = await whileTyping(
        t,
        `await page.fill('#name', 'AGENT' + done); await page.selectOption('#size', 'L')`,
        await another(t),
      );
      judge(t, o, 0);
      const values = t.told('field').map((x) => field(x.data, 'value'));
      t.is(values.includes('AGENT3'), 'the text of the agent arrived', values.slice(0, 9));
    }),
    check('the person types while an agent clicks in another of their tabs', async (t) => {
      const o = await whileTyping(
        t,
        `await page.click('#go'); await page.setChecked('#gift', done % 2 === 0)`,
        await another(t),
      );
      judge(t, o, forClicks(t, o, 2));
      t.is(t.told('says').length >= o.done, 'every click arrived', { clicks: t.told('says').length, done: o.done });
    }),
    check('the person types while an agent presses keys in another of their tabs', async (t) => {
      const o = await whileTyping(
        t,
        `await page.locator('#name').pressSequentially('AG'); await page.locator('#name').press('Enter')`,
        await another(t),
      );
      judge(t, o, forClicks(t, o, 5));
      const values = t.told('field').map((x) => String(field(x.data, 'value')));
      t.is(
        // A key of the person can land between them.
        values.some((v) => v.replaceAll(/[a-z]/g, '').includes('AGAG')),
        'the text of the agent arrived',
        values.slice(0, 9),
      );
    }),
  ],
});
