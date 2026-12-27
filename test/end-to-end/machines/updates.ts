// Updates while scripts run and wait. None is lost and none runs twice, as each writes itself down at the server.
import { check, js, set, type Test } from '../support/checks.ts';
import type { Agent, Said } from '../support/agent.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply, type Pages, type Routes } from '../support/site/server.ts';
import { sleep, until } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';

const keys = new Map<string, string>();
const pages: Pages = {
  '/key': page(
    'Key',
    `${FILLER}<button id="new" onclick="post('/make').then((r) => r.text()).then((x) => { out.textContent = x; tell('made') })">New key</button>`,
  ),
  '/buttons': page(
    'Buttons',
    `${FILLER}${['ONE', 'TWO', 'THREE'].map((word) => `<button onclick="tell('acted', '${word}')">${word}</button>`).join('')}`,
  ),
  '/open-requests': page('Requests', `${FILLER}<button id="ask" onclick="fetch('/count?k=' + K)">Ask</button>`),
};
const routes: Routes = { '/make': (hit, res) => reply(res, 200, keys.get(hit.k) ?? 'none') };

/** Versions count up by one: 7, or 1.0.7. */
export const countOf = (version: string | undefined): number => Number(/\d+$/.exec(version ?? '')?.[0]);

/** A script that says it ran, and in which version. */
const ran = (t: Test, n: number | string) =>
  `await fetch(${js(`${t.site.url}/ran?k=${t.k}&n=${n}`)}); return 'ran in ' + ${t.bench.product.versionInScript}`;
const versionOf = (r: Said) => countOf(/ran in ([\d.]+)/.exec(r.rest)?.[1]);

/** Scripts from several agents, one every `gap` milliseconds, until `over`. */
async function flood(t: Test, agents: readonly Agent[], gap: number, over: () => boolean) {
  const all: Promise<Said>[] = [];
  while (!over()) {
    const agent = agents[all.length % agents.length];
    if (agent) all.push(agent.ask({ code: ran(t, all.length) }));
    await sleep(gap);
  }
  return Promise.all(all);
}

async function withEverything(t: Test, extension: boolean): Promise<void> {
  const { product } = t.bench;
  const before = countOf(product.version());
  const agents = await Promise.all([t.agent(), t.agent(), t.agent()]);
  // What must live on: a page with its state, store, a secret, a tab of the person's marked secret, a listener.
  const password = t.vault.fresh('a password held by a tab during an update');
  const secret = t.vault.fresh('a secret held by a tab during an update');
  const key = t.vault.fresh('a key made after an update');
  keys.set(t.k, key);
  const theirs = await t.witness.open(t.page('/key', { whose: 'person' }), { active: false });
  const [plain, held, listening, marked] = await Promise.all([
    t.run(
      `await page.goto(${js(t.page('/plain'))}); await page.click('#count'); store.n = 41; store.list = [1, { a: 'two' }]; return 1`,
    ),
    t.run(`await page.goto(${js(t.page('/password'))}); await page.fill('#secret', ${js(password)}); await secret(${js(secret)});
      store.plain = 'kept'; store.typed = ${js(password)}; store.inside = { deep: [${js(secret)}] }; return 1`),
    t.run(
      `await page.goto(${js(t.page('/open-requests'))}); page.on('request', (r) => { (store.seen ??= []).push(r.url()) }); await page.click('#ask'); return 1`,
    ),
    t.run(
      `const mine = (await tabs()).find((x) => x.url?.includes(${js(`whose=person&k=${t.k}`)})); const p = await tab(mine.id); await secret(p); return 'marked ' + mine.id`,
    ),
  ]);
  const window = (await t.witness.tab(plain.tab))?.windowId;
  const atWork = await t.bench.person(t.page('/plain'));
  await until('the person’s window to have the focus', () => t.witness.page(atWork, 'document.hasFocus()'));

  const finishes = agents[0]?.ask({ code: `log('going on'); await sleep(4000); ${ran(t, 'running')}` });
  await sleep(700);
  let over = false;
  const others = flood(t, agents, 250, () => over);
  await sleep(500);
  const watch = setInterval(() => found.push(...t.vault.onDisk(product.folder)), 20);
  const found: string[] = [];
  const start = Date.now();
  const updated = await product.update({ extension });
  const took = Date.now() - start;
  await sleep(1500);
  over = true;
  const said = await others;
  clearInterval(watch);

  t.is(updated.ok && countOf(product.version()) === before + 1, 'the update went through', updated.text);
  t.is(took < 40_000, 'within half a minute or so', took);
  t.is(found.length === 0, 'no password or secret was on disk at any moment', [...new Set(found)]);
  const was = await finishes;
  t.is(was !== undefined && versionOf(was) === before, 'the running script finished in the old version', was?.text);
  const wrong = said.filter((r) => !r.ok || Number.isNaN(versionOf(r)));
  t.is(
    wrong.length === 0,
    `all ${said.length} scripts sent meanwhile gave an answer`,
    wrong.map((r) => r.text),
  );
  const counts = said.map((_, n) => t.hits('/ran').filter((h) => h.query.get('n') === String(n)).length);
  t.is(
    counts.every((n) => n === 1),
    'and each ran once',
    counts,
  );
  const versions = said.map(versionOf);
  t.is(versions.at(-1) === before + 1 && versions.includes(before + 1), 'the last ones in the new version', versions);
  t.is(
    versions.join() === versions.toSorted((a, b) => a - b).join(),
    'none in the old one after one ran in the new',
    versions,
  );

  // The browser closed the extension's own page, and with it all that the extension knew of windows.
  t.is((await t.witness.tab(atWork))?.active === true, 'the person’s tab is still in front');
  t.is((await t.witness.page(atWork, 'document.hasFocus()')) === true, 'and has the focus');
  const front = (await t.witness.tabs()).find((x) => x.active && x.windowId === window);
  if (t.kind === 'chrome') t.has(front?.url ?? '', /agents\.html$/, 'in the agents’ window it is our own page again');

  const kept = await t.run(
    `await page.click('#count'); return [await page.innerText('#out'), store.n + 1, store.list[1].a].join(' ')`,
    { tab: plain.tab },
  );
  t.has(kept.rest, /2 42 two/, 'page and store stayed');
  t.is((await t.witness.tab(plain.tab))?.windowId === window, 'and the window is the same');
  const l = await t.run(`await page.goto(${js(t.page('/plain'))}); return 1`);
  t.is((await t.witness.tab(l.tab))?.windowId === window, 'new tabs open in that window too');
  t.is((await t.witness.page(atWork, 'document.hasFocus()')) === true, 'and the person has the focus after all that');
  const again = await t.run(
    `return [store.plain, 'typed' in store, 'inside' in store, ${js(password)}, ${js(secret)}].join(' ')`,
    { tab: held.tab },
  );
  t.has(again.rest, /kept false false/, 'store without the password and the secret');
  t.has(again.told, /typed[\s\S]*inside|inside[\s\S]*typed/, 'the agent is told which ones are gone');
  await t
    .run(`await page.click('#ask')`, { tab: listening.tab })
    .then((r) => t.has(r.told, /listen|record/i, 'a listener ended, and its agent is told'));
  const person = /marked (\S+?:\d+)/.exec(marked.rest)?.[1] ?? '';
  const made = await t.run(`await page.click('#new'); await sleep(300); return 1`, { tab: person });
  t.is(
    numberOf(person) === theirs && (await t.heard('made')),
    'a page of the person marked secret makes its key',
    made.text,
  );
  t.hasNot(made.text, new RegExp(key), 'which stays secret');
}

/** An agent has read a page before, and comes back to it after the update. */
async function oldReferences(t: Test, program: 'updated' | 'killed'): Promise<void> {
  const refs = (text: string) => [...text.matchAll(/\b(?:f\d+)?e\d+\b/g)].map(([ref]) => ref);
  const seen = await t.run(`await page.goto(${js(t.page('/buttons'))}); return look(page)`);
  if (program === 'updated') t.is((await t.bench.product.update({ extension: false })).ok, 'the update went through');
  else t.bench.product.killProgram();
  // What comes before all others, so that whoever counts anew gives it the first number.
  await t.witness.page(
    numberOf(seen.tab),
    `document.body.insertAdjacentHTML('afterbegin', '<button onclick="tell(\\'acted\\', \\'NEW\\')">NEW</button>'); 1`,
  );
  const again = await t.run(`return look(page)`, { tab: seen.tab });
  const [old, fresh] = [refs(seen.rest), refs(again.rest)];
  t.is(old.length > 2 && fresh.length > 2 && !fresh.some((ref) => old.includes(ref)), 'all numbers are new', {
    old,
    fresh,
  });
  const clicks = old.map((ref) => `await page.locator('aria-ref=${ref}').click({ timeout: 500 }).catch(() => 0)`);
  await t.run(`${clicks.join('; ')}; return 1`, { tab: seen.tab });
  t.is(t.told('acted').length === 0, 'and an old one clicks nothing', t.told('acted'));
}

export const updates = set('updates', {
  options: { atOnce: 1 },
  pages,
  routes,
  checks: [
    check('with everything in flight, all goes on in the new version', (t) => withEverything(t, false), {
      within: 120_000,
    }),
    check('what an agent has seen before means nothing else afterwards', (t) => oldReferences(t, 'updated')),
    check('nor after the program was killed', (t) => oldReferences(t, 'killed')),
    check(
      'a script that runs on: nothing changes, and the job to wait for is named',
      async (t) => {
        const { product } = t.bench;
        const before = product.version();
        const agent = await t.agent();
        let done = false;
        const long = agent
          .ask({ code: `log('sending part 3'); await sleep(45_000); return 'the long one ended'` })
          .finally(() => (done = true));
        await sleep(1500);
        const update = product.update();
        await sleep(2000);
        const start = Date.now();
        const waiting = await t.run(ran(t, 'waiting'));
        t.is(Date.now() - start < 32_000, 'another script waited half a minute at most', Date.now() - start);
        t.is(waiting.ok && versionOf(waiting) === countOf(before), 'and then ran in the old version', waiting.text);
        const r = await update;
        t.is(!r.ok && product.version() === before, 'nothing was updated', r.text);
        t.has(r.text, /job-\w+/, 'the job is named');
        t.is(!done || /the long one ended/.test((await long).rest), 'the long one was left alone');
        t.has((await long).rest, /the long one ended/, 'and ended by itself');
        t.is(t.hits('/ran').length === 1, 'the waiting one ran once', t.hits('/ran').length);
      },
      { within: 120_000 },
    ),
  ],
});

export const updatesWithExtension = set('updates-with-extension', {
  options: { atOnce: 1 },
  pages,
  routes,
  checks: [
    check('the same when the extension changes too', (t) => withEverything(t, true), { within: 120_000 }),
    check('and once more', (t) => withEverything(t, true), { within: 120_000 }),
  ],
});
