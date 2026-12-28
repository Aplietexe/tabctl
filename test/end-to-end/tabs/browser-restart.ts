// The browser is closed or killed in the middle of the work and started again. Notes and finished files are kept, and
// the agents' window is found again. A window of the person's with the same page, or with the same number, is never
// taken for it.
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Said } from '../support/agent.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { sleep, until } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';

const names = (r: Said) => [...r.told.matchAll(/[\w.-]+\/chrome(?:\/[^\s:"\]]+)?:\d+/g)].map(([x]) => x);

/** Browsers write their tabs down in order, some seconds late. What is not there when they are killed, they cannot bring back. */
const hasWrittenDown = (t: Test, last: string): Promise<unknown> =>
  until(
    `the browser to write down ${last}`,
    () => {
      const folder = path.join(t.bench.folder, 'browser', 'Default', 'Sessions');
      const files = readdirSync(folder).filter((name) => name.startsWith('Session_'));
      return files.some((name) => readFileSync(path.join(folder, name), 'latin1').includes(last));
    },
    30_000,
  );

async function through(t: Test, kill: boolean): Promise<void> {
  const same = t.page('/state');
  const mine = await t.witness.open(same, { active: false });
  const here = () => t.bench.noLongerUntouched(mine);
  const [work, secret, form] = await Promise.all([
    t.run(`await page.goto(${js(same)}); store.kept = 'yes'; return 'left open'`),
    t.run(`await page.goto(${js(t.page('/key'))}); secret(page); return 'left open'`),
    t.run(
      `await page.goto(${js(t.page('/state', { n: 2 }))}); await page.fill('#text', 'typed, not saved'); return 'left open'`,
    ),
  ]);
  const agent = await t.agent();
  const last = t.page('/files');
  const running = agent.tryTo({
    code: `await page.goto(${js(last)}); log('part one done'); const [d] = await Promise.all([page.waitForEvent('download'), page.click('#get')]); await give(d);
      log('part two begun'); await sleep(1000); await page.evaluate(() => tell('ready')); await sleep(120_000); return 'the end'`,
  });
  await until('the file and the second part', () => t.told('ready').length > 0);
  const list = await t.ask({ job: 'list' });
  const job =
    [...list.text.matchAll(/([\w.-]+\/chrome(?:\/[^\s"':]+)?\/job-\w+)[^\n]*runn/gi)].map((m) => m[1] ?? '')[0] ?? '';
  t.is(job !== '', 'the job runs', list.text);
  if (kill) {
    await hasWrittenDown(t, last);
    await t.bench.browser.kill();
  } else await t.bench.browser.end();
  here();
  const said = await running;
  t.is(typeof said === 'string' || !/the end/.test(said.rest), 'the script did not end as if all were well', said);
  const other = await t.agent();
  const closed = await other.ask({ job: 'list' });
  t.has(closed.text, new RegExp(`${job}: lost in a restart`), 'the list has the job while the browser is closed');
  await t.bench.startBrowser();

  const end = await until(
    'the program to answer about the job',
    async () => {
      const r = await other.ask({ job });
      return /part one done/.test(r.text) && r;
    },
    40_000,
    1000,
  );
  t.has(end.text, /part one done[\s\S]*part two begun/, 'how far it got');
  t.has(end.told, /restart|closed|ended/i, 'and why it ended');
  t.is(!end.running && !/the end/.test(end.rest), 'it is not said to run or to be finished', end.told);
  // The script never said where its file is, so the job itself has to know.
  const [file] = end.files;
  t.is(!!file && existsSync(file) && readFileSync(file, 'utf8') === `file of ${t.k}`, 'the finished file is there', {
    file,
    text: end.text,
  });

  // The restored tabs: two of the agents, one of the person, two of which show the same page.
  const open = async () => (await t.witness.tabs()).filter((x) => x.url.includes(t.k));
  const back = await t.run(`await page.click('#act'); return 'RAN IT'`, { tab: work.tab });
  t.hasNot(back.rest, /RAN IT/, 'an old name runs no script');
  t.has(back.told, /restart/i, 'and says why');
  const next = names(back).find((x) => numberOf(x) !== numberOf(work.tab)) ?? '';
  const now = await until('the tabs', async () => ((await open()).length >= 5 ? open() : undefined)).catch(open);
  const twins = now.filter((x) => x.url === same);
  t.is(twins.length === 2, 'the same page is there twice as before, not three times', now);
  const persons = now.find((x) => x.url.includes(t.k) && x.url === same && x.id !== numberOf(next));
  t.is(!!persons && twins.some((x) => x.id === numberOf(next)), 'the new name is one of the two', {
    back: back.told,
    twins,
  });
  // Of a browser that was killed at once some tabs come back only when an agent asks for them.
  const agentsWindow = now.find((x) => x.url.includes('n=2'))?.windowId;
  const itsWindow = twins.find((x) => x.id === numberOf(next))?.windowId;
  t.is(
    itsWindow === (agentsWindow ?? itsWindow) && persons?.windowId !== itsWindow,
    'the one in the agents’ window, and not the person’s',
    { now, next, agentsWindow },
  );
  const works = await t.run(`await page.click('#act'); return 'RAN IT'`, { tab: next });
  t.has(works.rest, /RAN IT/, 'the new name works');
  t.is(await t.heard('acted'), 'one click arrived', t.told('acted'));

  const hidden = await t.run('return 1', { tab: secret.tab });
  const secretNow = names(hidden).find((x) => numberOf(x) !== numberOf(secret.tab)) ?? '';
  const key = t.vault.fresh('a key after a restart');
  keys.set(t.k, key);
  await t.run(`await page.click('#new'); await sleep(500)`, { tab: secretNow });
  t.is(await t.heard('made'), 'a page marked secret still is, and its key was made', hidden.told);
  const lost = await t.run('return 1', { tab: form.tab });
  t.has(lost.told, /not saved|lost/i, 'what was typed and not saved is said to be lost');
}
const keys = new Map<string, string>();

/** A browser writes down how far it has counted its tabs and windows up to 10 s later. One that is killed before that is
 *  followed by one that gives the same numbers again. Here an earlier count is put back, so that it happens every time. */
async function killedAndCountsFrom(t: Test, number: number): Promise<void> {
  const file = path.join(t.bench.folder, 'browser', 'Local State');
  const state = () => JSON.parse(readFileSync(file, 'utf8')) as { session_id_generator_last_value?: string };
  await until('the browser to save how far it has counted', () => state().session_id_generator_last_value);
  await t.bench.browser.kill();
  writeFileSync(file, JSON.stringify({ ...state(), session_id_generator_last_value: String(number) }));
}

async function sameNumbers(t: Test): Promise<void> {
  const old: { readonly tab: string; readonly page: string }[] = [];
  for (let n = 1; n <= 4; n++) {
    const address = t.page('/state', { n });
    old.push({ tab: (await t.run(`await page.goto(${js(address)}); return 'left open'`)).tab, page: address });
  }
  // Chrome skips 50 numbers after a restart. Leave room for the windows and tabs it restores.
  await killedAndCountsFrom(t, Math.min(...old.map(({ tab }) => numberOf(tab))) - 130);
  await t.bench.startBrowser();
  const numbers = async () => new Set((await t.witness.tabs()).map(({ id }) => id));
  // One that is killed so early may not bring back all windows, not even those of the person.
  const first = await numbers();
  for (const { id } of t.bench.persons.filter((one) => !first.has(one.id))) t.bench.noLongerUntouched(id);

  const taken = async () => {
    const now = await numbers();
    return old.filter(({ tab }) => now.has(numberOf(tab)));
  };
  const open = () => t.witness.open('about:blank', { active: false });
  for (let i = 0; i < 12 && !(await taken()).length; i++) await Promise.all(Array.from({ length: 10 }, open));
  const again = await taken();
  t.is(again.length > 0, 'a new tab has the number of an old one', { old, now: [...(await numbers())] });
  for (const one of again) {
    const { rest, told } = await t.run(`return 'RAN IT'`, { tab: one.tab });
    t.hasNot(rest, /RAN IT/, 'an old name runs no script');
    t.has(told, /restart/i, 'and says why');
    t.is(told.includes(one.page), 'and which page it was', { told, page: one.page });
  }
  const fresh = await t.run(`await page.goto(${js(t.page('/state'))}); return 'left open'`);
  t.is(!old.some(({ tab }) => tab === fresh.tab), 'a new tab has a new name', fresh.told);
}

/** The same for windows: the person's gets the number that the agents' window had. Its tabs stay the person's. */
async function sameNumberOfWindow(t: Test): Promise<void> {
  for (const { id } of t.bench.persons.slice()) t.bench.noLongerUntouched(id);
  const theirs = async (count: number): Promise<number> => {
    await killedAndCountsFrom(t, count);
    // Nothing comes back, as when somebody has said so in the settings.
    rmSync(path.join(t.bench.folder, 'browser', 'Default', 'Sessions'), { recursive: true, force: true });
    await t.bench.startBrowser(t.page('/state', { whose: 'person' }));
    const isTheirs = async () => (await t.witness.tabs()).find(({ url }) => url.includes('whose=person'));
    return (await until('the window of the person', isTheirs)).windowId;
  };
  // How many numbers it skips until the first window is found out by the first try.
  let [number, window, skipped] = [0, -1, 60];
  for (let tries = 1; window !== number && tries <= 5; tries++) {
    const old = await t.run(`await page.goto(${js(t.page('/state'))}); return 'left open'`);
    number = (await t.witness.tab(old.tab))?.windowId ?? 0;
    window = await theirs(number - skipped);
    skipped += window - number;
  }
  t.is(window === number, 'a window of the person has the number', { number, window });
  const blank = Number(
    await t.witness.browser(`chrome.tabs.create({ url: 'about:blank', windowId: ${number} }).then(({ id }) => id)`),
  );
  // An empty tab that looks like one of the agents' is closed after 10 s.
  await sleep(12_000);
  const now = await t.witness.tabs();
  const inTheirs = now.filter(({ windowId }) => windowId === number);
  t.is(!inTheirs.some(({ url }) => url.endsWith('agents.html')), 'our page is not in it', inTheirs);
  t.is(
    inTheirs.some(({ id }) => id === blank),
    'its empty tab is still there',
    inTheirs,
  );
  const next = await t.run(`await page.goto(${js(t.page('/state', { n: 2 }))}); return 'left open'`);
  t.is((await t.witness.tab(next.tab))?.windowId !== number, 'and nothing of an agent comes into it', next.told);
}

/** The browser has brought the agents' window back under another number, and then the extension is loaded again. */
async function updateAfterRestart(t: Test): Promise<void> {
  const windowOf = async ({ tab }: Said) => (await t.witness.tab(tab))?.windowId;
  const old = await t.run(`await page.goto(${js(t.page('/state'))}); return 'left open'`);
  t.is((await t.bench.product.update({ extension: true })).ok, 'the update went through');
  const next = await t.run(`await page.goto(${js(t.page('/state', { n: 2 }))}); return 'left open'`);
  t.is((await windowOf(old)) === (await windowOf(next)), 'new tabs go into the same window', next.told);
}

const pages = {
  '/state': page(
    'State',
    `${FILLER}<input id="text" aria-label="Text"><button id="act" onclick="tell('acted')">Act</button>`,
  ),
  '/key': page(
    'Key',
    `${FILLER}<button id="new" onclick="post('/make').then((r) => r.text()).then((x) => { out.textContent = x; tell('made') })">New key</button>`,
  ),
  '/files': page('Files', `${FILLER}<a id="get" href="/file">File</a>`),
};
const routes = {
  '/make': (hit: { k: string }, res: Parameters<typeof reply>[0]) => reply(res, 200, keys.get(hit.k) ?? 'none'),
  '/file': (hit: { k: string }, res: Parameters<typeof reply>[0]) => {
    res.setHeader('content-disposition', 'attachment; filename="part.txt"');
    reply(res, 200, `file of ${hit.k}`);
  },
};

export const browserRestart = set('browser-restart', {
  options: { atOnce: 1 },
  pages,
  routes,
  checks: [
    check('the browser is closed and started again in the middle of the work', (t) => through(t, false), {
      within: 150_000,
    }),
    check('an update after that finds the agents’ window', updateAfterRestart, { within: 60_000 }),
  ],
});
export const browserKilled = set('browser-killed', {
  options: { atOnce: 1 },
  pages,
  routes,
  checks: [
    check('the browser is killed and started again in the middle of the work', (t) => through(t, true), {
      within: 150_000,
    }),
    check('the browser is killed at once and gives the same numbers again', sameNumbers, { within: 150_000 }),
    check('and a window of the person gets the number of the agents’ window', sameNumberOfWindow, { within: 150_000 }),
  ],
});
