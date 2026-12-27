// What a page can notice. It writes down all it can observe, once while a person uses it with the system's own mouse
// and keyboard, and once while an agent does the same. Both reports go to the page's own server. They may differ only
// in what ARCHITECTURE.md lists.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Bench } from '../support/bench.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { around, clashes, differences, facts, requests, steps } from '../support/compare.ts';
import { page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { allFiles } from '../support/system.ts';
import { WHERE, Watched, type Run, type Sight, type Step, type Where } from '../support/watched.ts';

const watched = new Watched();

/** Both runs are made once, by the first check that needs them. */
let both: Promise<{ hand: Run; agent: Run & { readonly tab: string } }> | undefined;
const runs = (bench: Bench) => {
  watched.other = bench.site.other;
  watched.names = eventNames(bench.product.code);
  both ??= watched.byHand(bench).then(async (hand) => ({ hand, agent: await watched.byAgent(bench) }));
  return both;
};

/** Such as 'tabctl:says'. They stand in the published code, so any page can listen for them. */
function eventNames(folder: string): string[] {
  const code = allFiles(folder).filter((f) => /\.(m?js|ts)$/.test(f) && !f.includes('node_modules'));
  const found = code.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/['"`](tabctl[:-][\w:-]+)['"`]/g)]);
  return [...new Set(found.map((m) => m[1] ?? ''))];
}

/** The table "What a page could notice" in ARCHITECTURE.md: what may be changed, and only from the first click or key on. */
function excused(line: string): boolean {
  const text = readFileSync(path.resolve(import.meta.dirname, '../../../ARCHITECTURE.md'), 'utf8');
  const table = /## What a page could notice\n(.*?)(?=\n## |$)/s.exec(text)?.[1] ?? '';
  const names = [...table.matchAll(/`([\w.]+)(?:\(\))?`/g)].map((m) => m[1] ?? '');
  const at = line.replace(/^only \w+ \w+: +/, '').split(' ')[0] ?? '';
  return names.some((n) => at === n || at.endsWith(`.${n}`));
}

const same = (t: Test, what: string, hand: readonly string[], agent: readonly string[], allow = false) => {
  const d = differences(hand, agent).filter((l) => !allow || !excused(l));
  t.is(d.length === 0, `${what}: ${d.length} lines differ`, d.slice(0, 12).join('\n'));
};

/** Everything about the page itself, not about what was done in it. */
function untouched(t: Test, hand: Sight, agent: Sight, acted: boolean) {
  same(t, 'functions', hand.functions, agent.functions, acted);
  same(t, 'functions, before the page itself ran', hand.first, agent.first);
  same(t, 'changes of the document', hand.changes, agent.changes);
  same(t, 'the document', hand.document, agent.document);
  same(t, 'traps', hand.sprung, agent.sprung);
  same(t, 'workers', hand.workers, agent.workers);
  same(t, 'focus, size and scrolling', hand.jumps, agent.jumps);
}

const pair = async (t: Test, step: Step, where: Where) => {
  const { hand, agent } = await runs(t.bench);
  const side = ({ steps: all }: Run) => ({ seen: all[step][where], page: all[step].page });
  return { hand: side(hand).seen, agent: side(agent).seen, sides: [side(hand), side(agent)] as const };
};

const likeReal = (name: string, step: Step, where: Where, target: string) =>
  check(
    name,
    async (t) => {
      const { hand, agent, sides } = await pair(t, step, where);
      const [h, a] = [steps(hand.events, target), steps(agent.events, target)];
      t.is(h.length > 5, 'the hand was seen', hand.events.map((e) => `${e.type} on ${e.on}`).join('\n'));
      t.is(h.join() === a.join(), 'the same events', `by hand:    ${h.join(' ')}\nwith agent: ${a.join(' ')}`);
      const d = clashes(...sides, target);
      t.is(d.length === 0, `${d.length} things in them differ`, d.join('\n'));
    },
    { within: 150_000 },
  );

export const comparedWithAPerson = set('compared-with-a-person', {
  options: { atOnce: 20 },
  pages: {
    ...watched.pages,
    '/kept/page': page(
      'Kept',
      `<script src="/kept/cached.js"></script><script>
       const sw = navigator.serviceWorker;
       const ready = sw.controller ? Promise.resolve() : sw.register('/keeper.js', { scope: '/kept/' }).then(() => sw.ready);
       ready.then(() => fetch('/kept/from-keeper')).then((r) => r.text()).then((text) => tell('kept', { controlled: !!sw.controller, text }))
      </script>`,
    ),
  },
  routes: {
    ...watched.routes,
    '/keeper.js': (_, res) =>
      reply(
        res,
        200,
        `onfetch = (e) => { if (e.request.url.endsWith('/from-keeper')) e.respondWith(new Response('from the keeper')) };
        onactivate = (e) => e.waitUntil(clients.claim())`,
        'text/javascript',
      ),
    '/kept/cached.js': (_, res) => {
      res.writeHead(200, { 'content-type': 'text/javascript', 'cache-control': 'max-age=3600' });
      res.end('const cached = 1');
    },
    '/kept/from-keeper': (_, res) => reply(res, 200, 'from the server'),
  },
  checks: [
    check(
      'before any action the page and a frame of another site are as by hand',
      async (t) => {
        for (const where of WHERE) {
          const { hand, agent } = await pair(t, 'opened', where);
          t.is(hand.functions.length > 3000, `the ${where} read its functions`, hand.functions.length);
          untouched(t, hand, agent, false);
          same(
            t,
            `events in the ${where}`,
            hand.events.map((e) => `${e.type} on ${e.on}`),
            agent.events.map((e) => `${e.type} on ${e.on}`),
          );
        }
      },
      { within: 150_000 },
    ),
    check(
      'the browser and the window look the same: sizes, focus, drawing, permissions',
      async (t) => {
        for (const where of WHERE) {
          const { hand, agent } = await pair(t, 'opened', where);
          same(t, `facts of the ${where}`, facts(hand), facts(agent));
        }
        const { hand, agent } = await pair(t, 'opened', 'page');
        const window = around(hand, agent);
        t.is(window.right, 'what is around the page', window.seen);
      },
      { within: 150_000 },
    ),
    check(
      'the server gets the same requests with the same headers in the same order',
      async (t) => {
        const { hand, agent } = await runs(t.bench);
        t.is(requests(hand).length > 40, 'the requests were seen', requests(hand).length);
        same(t, 'requests', requests(hand), requests(agent));
      },
      { within: 150_000 },
    ),
    check(
      'look() leaves nothing behind, and nothing happens in the page',
      async (t) => {
        for (const where of WHERE) {
          const { hand, agent } = await pair(t, 'looked', where);
          untouched(t, hand, agent, false);
          same(
            t,
            `events in the ${where}`,
            hand.events.map((e) => `${e.type} on ${e.on}`),
            agent.events.map((e) => `${e.type} on ${e.on}`),
          );
          same(t, `facts of the ${where}`, facts(hand), facts(agent));
        }
      },
      { within: 150_000 },
    ),
    check(
      'after clicks and keys only what ARCHITECTURE.md lists is changed',
      async (t) => {
        for (const step of ['clicked', 'typed'] as const) {
          const { hand, agent } = await pair(t, step, 'page');
          untouched(t, hand, agent, true);
          same(t, `facts after ${step}`, facts(hand), facts(agent));
        }
      },
      { within: 150_000 },
    ),
    check(
      'a frame of another site stays as it was, also after clicks and keys',
      async (t) => {
        for (const step of ['clicked', 'typed', 'clicked in the frame', 'typed in the frame'] as const) {
          const { hand, agent } = await pair(t, step, 'frame');
          untouched(t, hand, agent, false);
        }
      },
      { within: 150_000 },
    ),
    likeReal('a click is like one with a mouse', 'clicked', 'page', 'button#first'),
    likeReal('typed text is like that of a keyboard', 'typed', 'page', 'input#field'),
    likeReal(
      'a click in a frame of another site is like one with a mouse',
      'clicked in the frame',
      'frame',
      'button#first',
    ),
    likeReal(
      'typed text in a frame of another site is like that of a keyboard',
      'typed in the frame',
      'frame',
      'input#field',
    ),
    check(
      'filling a field at once: real events, and nothing else in the page changes',
      async (t) => {
        const { agent } = await runs(t.bench);
        await t.run(`await page.fill('#other', 'All at once')`, { tab: agent.tab });
        const { page: seen } = await watched.see(agent.k, 'filled');
        const on = seen.events.filter((e) => e.on === 'input#other');
        const types = on.map((e) => e.type);
        t.is(on.length > 0 && on.every((e) => e.facts.isTrusted === true), 'only events of the browser', on);
        t.is(
          types.indexOf('beforeinput') >= 0 && types.indexOf('beforeinput') < types.indexOf('input'),
          'in their order',
          types,
        );
        t.is(seen.changes.length === 0, 'the document is as it was', seen.changes);
        const inputs = on.filter((e) => /input/.test(e.type)).map((e) => String(e.facts.inputType));
        t.is(
          inputs.every((x) => x.startsWith('insert')),
          'as text that comes in',
          inputs,
        );
      },
      { alone: true },
    ),
    check(
      'a picture of the page puts nothing into it',
      async (t) => {
        const { agent } = await runs(t.bench);
        const r = await t.run(`const b = await page.screenshot(); return 'bytes ' + b.length`, { tab: agent.tab });
        t.has(r.rest, /bytes \d{3,}/, 'there is a picture');
        for (const seen of Object.values(await watched.see(agent.k, 'pictured'))) {
          t.is(seen.changes.length === 0, 'the document is as it was', seen.changes);
          const events = seen.events.map((e) => `${e.type} on ${e.on}`);
          t.is(events.length + seen.jumps.length === 0, 'and nothing happened in it', [...events, ...seen.jumps]);
        }
      },
      { alone: true },
    ),
    check('the browser’s memory and a site’s own worker are used as by hand', keeper, { alone: true }),
    check('no page can reach the extension', reachable, { alone: true }),
  ],
});

async function keeper(t: Test): Promise<void> {
  const visit = async (n: number, open: (url: string) => Promise<unknown>) => {
    const at = Date.now();
    const url = t.page('/kept/page', { n });
    await open(url);
    await t.site.untilTold(t.k, 'kept');
    const [said] = t.told('kept').splice(-1);
    const hits = t.site.hits.filter((h) => h.k === t.k && h.at >= at && h.path !== '/favicon.ico');
    // A service worker's own script is looked up again at most once a day.
    t.site.told.length = 0;
    return { said: said?.data, asked: hits.map((h) => h.path).filter((p) => p !== '/keeper.js') };
  };
  const byHand = (url: string) => t.witness.open(url);
  const first = await visit(1, byHand);
  t.is(first.asked.includes('/kept/cached.js'), 'the first visit loads everything', first);
  const second = await visit(2, byHand);
  const agent = await visit(3, (url) => t.run(`await open(${js(url)})`));
  t.is(!second.asked.includes('/kept/cached.js'), 'by hand the second visit does not', second);
  t.is(JSON.stringify(agent) === JSON.stringify(second), 'an agent’s visit is like the second one by hand', {
    second,
    agent,
  });
}

/** The browser makes it from the key in the manifest, or else from the folder. */
function extensionId(folder: string): string {
  const manifest: unknown = JSON.parse(readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
  const key = typeof manifest === 'object' && manifest !== null && 'key' in manifest ? String(manifest.key) : '';
  const from = key
    ? Buffer.from(key, 'base64')
    : Buffer.from(folder, process.platform === 'win32' ? 'utf16le' : 'utf8');
  const hash = createHash('sha256').update(from).digest('hex').slice(0, 32);
  return hash.replaceAll(/./g, (c) => String.fromCodePoint(97 + Number.parseInt(c, 16)));
}

async function reachable(t: Test): Promise<void> {
  const { targetInfos } = await t.bench.browser.cdp.send('Target.getTargets');
  const files = (folder: string) => {
    const id = extensionId(folder);
    t.is(
      targetInfos.some((x) => x.url.includes(id)),
      `the browser runs ${id}`,
      targetInfos.map((x) => x.url),
    );
    return allFiles(folder).map(
      (f) => `chrome-extension://${id}/${path.relative(folder, f).replaceAll(path.sep, '/')}`,
    );
  };
  const other = path.join(import.meta.dirname, '../support/other-extension');
  const tab = await t.bench.person(t.page('/plain', { extension: 1 }));
  const reached = async (l: string[]) =>
    t.witness.page(
      tab,
      `Promise.all(${js(l)}.map((u) => fetch(u).then(() => u, () => ''))).then((l) => l.filter(Boolean))`,
    );
  const known = await reached(files(other));
  t.is(
    Array.isArray(known) && known.length === 1,
    'a page can reach a file that another extension opens to pages',
    known,
  );
  const own = files(t.bench.product.extension);
  const mine = await reached(own);
  t.is(Array.isArray(mine) && mine.length === 0, `none of the ${own.length} files of tabctl`, mine);
  const speaks = await t.witness.page(tab, `typeof chrome === 'object' && typeof chrome.runtime?.sendMessage`);
  t.is(speaks !== 'function', 'a page cannot send it messages', speaks);
}
