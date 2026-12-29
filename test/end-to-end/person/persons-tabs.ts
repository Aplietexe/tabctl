// An agent works in a tab of the person. No window opens there meanwhile, nothing they typed is lost, and afterwards
// the page has its own functions back and asks the person again.
import { mkdirSync, writeFileSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { PATIENCE_MS } from '../../harness/patience.ts';
import { check, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import type { Hit } from '../support/site/server.ts';
import { happens, sleep, until } from '../support/wait.ts';

const APP = 'zoommtg://zoom.example/join?confno=777';
const MEETING = 'tabctl-meeting:join?time=12:30';

/** Everything the page can see of the functions that open a window. */
export const FUNCTIONS = `JSON.stringify(['alert', 'confirm', 'prompt', 'print', 'open', 'showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker'].map((n) =>
  [n, String(window[n]), Object.getOwnPropertyDescriptor(window, n)?.writable, window[n]?.name, window[n]?.length])
  .concat([['credentials', String(navigator.credentials.get), String(navigator.credentials.create)], ['place', String(navigator.geolocation.getCurrentPosition)],
    ['notify', String(Notification.requestPermission)], ['media', String(navigator.mediaDevices?.getUserMedia)]]))`;

interface Mine {
  readonly id: number;
  readonly tab: string;
}
/** A tab of the person, and its name for an agent. */
export async function mine(t: Test, path: string): Promise<Mine> {
  const id = await t.witness.open(t.page(path), { active: false });
  const r = await t.run(`return (await tabs()).find((x) => x.url.includes(${js(t.k)})).id`);
  return { id, tab: r.rest.trim() };
}
export const close = (t: Test, m: Mine) => t.witness.browser(`chrome.tabs.remove(${m.id}).then(() => 0)`);

const PAGES = {
  '/own': page(
    'Own',
    `${FILLER}<button id="ask" onclick="tell('answer', confirm('Really send it?'))">Ask</button><button id="print" onclick="print(); tell('printed')">Print</button>
       <a id="app" href="${APP}">Join</a><a id="server" href="/to-app">Join by the server</a>
       <a id="meeting" href="/meeting">Meeting</a><a id="popup" target="_blank" href="/meeting">New meeting</a>
       <a id="web" href="/web">Web meeting</a>
       <input type="file" id="file" hidden><button id="choose" onclick="file.click()">Choose</button>
       <button id="window" onclick="window.open('/asks?k=' + K)">Window</button><button id="after" onclick="tell('after')">After</button>
       <button id="place" onclick="navigator.geolocation.getCurrentPosition(() => 0, () => 0)">Place</button>`,
  ),
  '/asks': page('Asks', `<script>tell('window', confirm('A new window asks'))</script>`),
  '/draft': page(
    'Draft',
    `${FILLER}<textarea id="text" aria-label="Text"></textarea><a id="away" href="/plain">Away</a>
       <script>let changed = false; text.oninput = () => { changed = true }; addEventListener('beforeunload', (e) => { if (changed) e.preventDefault() })</script>`,
  ),
};
const redirect = (location: string) => (_: Hit, res: ServerResponse) => void res.writeHead(302, { location }).end();
const ROUTES = { '/to-app': redirect(APP), '/meeting': redirect(MEETING), '/web': redirect('plain?time=12:30') };

const noWindow = (id: string) =>
  check(`in a tab of the person: "${id}" opens no window while a script uses it, and the agent is told`, async (t) => {
    const m = await mine(t, '/own');
    const r = await t.run(
      `await page.click('#${id}'); await sleep(1500); await page.click('#after', { timeout: ${PATIENCE_MS} }); return 'went on'`,
      { tab: m.tab },
    );
    t.has(r.rest, /went on/, 'the script goes on');
    t.is(await t.heard('after'), 'the tab works', r.text);
    const words = {
      ask: /Really send it/,
      print: /\.pdf/,
      app: /confno=777/,
      server: /confno=777/,
      choose: /./,
      window: /A new window asks|opened again/,
      place: /location/i,
    }[id];
    t.has(r.told, words ?? /./, 'told');
    t.is(await t.witness.alive(m.id), 'it answers afterwards');
    await close(t, m);
  });

export const personsTabs = set('persons-tabs', {
  options: { atOnce: 3 },
  pages: PAGES,
  routes: ROUTES,
  checks: [
    ...['ask', 'print', 'app', 'choose', 'place'].map(noWindow),
    check('after the script the functions of the page are as before', async (t) => {
      const m = await mine(t, '/own');
      const before = await t.witness.page(m.id, FUNCTIONS);
      const r = await t.run(
        `await page.click('#ask'); await page.click('#print'); await page.click('#after'); return page.evaluate(() => 'used')`,
        { tab: m.tab },
      );
      t.has(r.rest, /used/, 'the script ran');
      const same = async () => (await t.witness.page(m.id, FUNCTIONS)) === before;
      t.is(await happens(same, 3000), 'the same functions', { before, now: await t.witness.page(m.id, FUNCTIONS) });
      await close(t, m);
    }),
    check(
      'after the script the person’s own question is asked again, and waits for the person',
      async (t) => {
        const m = await mine(t, '/own');
        const answers = () => t.told('answer').map((x) => x.data);
        const front = () => t.witness.browser(`chrome.tabs.update(${m.id}, { active: true }).then(() => 0)`);
        /** The person clicks. As long as nobody answers, the page stands still. Then they say yes. */
        const asked = async (what: string) => {
          await front();
          await sleep(1000);
          const before = answers().length;
          const click = t.witness.page(m.id, `ask.click(), 1`, { click: true, within: 8000 }).catch(() => 'waits');
          await sleep(1500);
          t.is(answers().length === before, `${what}: nobody answers for the person`, answers());
          await t.bench.display?.xdotool('key', 'Return');
          await click;
          t.is(
            await happens(() => answers().length === before + 1 && answers().at(-1) === true, 5000),
            `${what}: the answer is the person’s`,
            answers(),
          );
        };
        if (t.bench.display) await asked('before');
        if (t.bench.display) {
          const reads = t.run(`await page.locator('#done').waitFor({ state: 'attached' }); return page.title()`, {
            tab: m.tab,
          });
          await sleep(1500);
          await asked('while a script waits for something in the page');
          await t.witness.page(m.id, `after.id = 'done', 1`);
          t.has((await reads).rest, /Own/, 'the script saw it');
          await t.witness.page(m.id, `done.id = 'after', 1`);
        }
        await t.run(`await page.click('#ask'); await page.click('#after')`, { tab: m.tab });
        await t.heard('answer', t.bench.display ? 3 : 1);
        if (t.bench.display) await asked('after');
        await close(t, m);
      },
      { alone: true },
    ),
    check(
      'a page that would ask before losing text stays, whatever the script does, and the agent is told',
      async (t) => {
        const ways = {
          goto: `await page.goto(${js(t.page('/plain'))})`,
          reload: `await page.reload()`,
          link: `await page.click('#away')`,
          script: `await page.evaluate(() => { location.href = '/plain' })`,
        };
        for (const [what, code] of Object.entries(ways)) {
          const m = await mine(t, `/draft?way=${what}`);
          await t.witness.page(m.id, `text.focus(); document.execCommand('insertText', false, 'my long letter'); 1`, {
            click: true,
          });
          const r = await t.run(`${code}; await sleep(800); return 'done'`, { tab: m.tab });
          const text = await t.witness.page(m.id, 'text.value').catch(() => 'the page is gone');
          t.is(text === 'my long letter', `${what}: the text is still there`, { text, answer: r.text });
          t.has(r.told, /unsaved|not saved|lose|losing|leave|stays|kept/i, `${what}: told`);
          await t.witness.browser(`chrome.tabs.get(${m.id}).then(() => 0)`).catch(() => undefined);
          const still = await t.witness.tab(m.id);
          if (still) {
            await t.witness.page(m.id, 'changed = false');
            await close(t, m);
          }
        }
      },
      { within: 90_000 },
    ),
    check(
      'what the page asks the person is theirs until a script acts there, also when it was open before',
      async (t) => {
        const m = await mine(t, '/own');
        const answers = () => t.told('answer').map((x) => x.data);
        // A script that listens has not acted, nor has a call that was called off before it began.
        const listens = `page.on('dialog', (d) => d.accept());
          await page.waitForFunction(() => tell('ran'), undefined, { signal: AbortSignal.abort() }).catch(() => 0);
          await sleep(2500); return page.url()`;
        const uses = t.run(listens, { tab: m.tab });
        await sleep(1000);
        const click = t.witness.page(m.id, `ask.click(), 1`, { click: true, within: 60_000 }).catch(() => {});
        t.has((await uses).rest, /\/own/, 'a script that listens for questions ends');
        t.is(answers().length === 0, 'and has not answered for the person', answers());
        t.is(t.told('ran').length === 0, 'nor did what was called off run');
        const [reads, does] = [`return page.innerText('h1')`, `await page.click('#after'); return 'went on'`];
        const where = await t.run(`return page.url()`, { tab: m.tab });
        t.is(where.ok, 'a script that needs nothing of the page goes on', where.text);
        const read = await t.run(reads, { tab: m.tab });
        t.has(read.text, /theirs to give/, 'one that reads hears why the page does not answer');
        t.is(answers().length === 0, 'and nobody has answered for the person', answers());
        const acts = await t.run(does, { tab: m.tab });
        t.has(acts.rest, /went on/, 'one that acts goes on');
        t.is(acts.ms < 8_000, 'without waiting for the page to be read as it stands still', acts.ms);
        t.has(acts.told, /Really send it\?.*Cancel/, 'and hears what was asked and answered');
        t.is(answers().join() === 'false', 'Cancel', answers());
        await click;
        await close(t, m);
      },
    ),
    check('a question from before any script came to the tab: the agent hears who can answer', async (t) => {
      const m = await mine(t, '/own');
      void t.witness.page(m.id, `ask.click(), 1`, { click: true, within: 60_000 }).catch(() => {});
      await sleep(500);
      const r = await t.run(`return page.title()`, { tab: m.tab });
      t.is(!r.ok, 'the script did not run', r.text);
      t.has(r.told, /did not answer.*only the person can answer/, 'it says why that can be');
      t.is(!t.told('answer').length, 'and nobody has answered', t.told('answer'));
      await close(t, m);
    }),
    check('a script that says yes to losing the text loses it, and the agent is told', async (t) => {
      const m = await mine(t, '/draft');
      await t.witness.page(m.id, `text.focus(); document.execCommand('insertText', false, 'my long letter'); 1`, {
        click: true,
      });
      const leave = `page.once('dialog', (d) => d.accept()); await page.goto(${js(t.page('/plain'))}); return page.title()`;
      const r = await t.run(leave, { tab: m.tab });
      t.has(r.rest, /Plain/, 'it left');
      t.has(r.told, /not saved.*lost/, 'told');
      await close(t, m);
    }),
    check(
      'page.close() in such a tab: it stays too, the script goes on, and the agent is told',
      async (t) => {
        const m = await mine(t, '/draft');
        await t.witness.page(m.id, `text.focus(); document.execCommand('insertText', false, 'my long letter'); 1`, {
          click: true,
        });
        const r = await t.run(`await page.close(); return 'done'`, { tab: m.tab });
        const text = await t.witness.page(m.id, 'text.value').catch(() => 'the page is gone');
        t.is(text === 'my long letter', 'the text is still there', { text, answer: r.text });
        t.is(!r.running, 'the script goes on', r.text);
        if (await t.witness.tab(m.id)) {
          await t.witness.page(m.id, 'changed = false');
          await close(t, m);
        }
      },
      { alone: true, within: 80_000 },
    ),
    check('an agent works in a tab of the person: nothing in it is lost, and it stays open', async (t) => {
      const m = await mine(t, '/draft');
      const token = await t.witness.page(m.id, 'TOKEN');
      await t.run(`await page.fill('#text', 'by the agent'); return look(page)`, { tab: m.tab });
      const seen = await until('the text', () => t.witness.page(m.id, 'text.value'));
      t.is(seen === 'by the agent', 'the text is there', seen);
      t.is((await t.witness.page(m.id, 'TOKEN')) === token, 'in the same page');
      await t.witness.page(m.id, 'changed = false');
      await close(t, m);
    }),
  ],
});

/** By themselves: a question of the browser here can stop clicks in every tab. */
export const personsTabsWindow = set('persons-tabs-window', { pages: PAGES, checks: [noWindow('window')] });
export const personsTabsServer = set('persons-tabs-server', {
  pages: PAGES,
  routes: ROUTES,
  checks: [
    noWindow('server'),
    check('a relative redirect with a time in its query stays on the web', async (t) => {
      const m = await mine(t, '/own');
      const r = await t.run(`await page.click('#web'); return page.url()`, { tab: m.tab });
      t.has(r.rest, /\/plain\?time=12:30/, 'the page loaded');
      t.hasNot(r.told, /open an app/, 'no app');
      await close(t, m);
    }),
    check(
      'an app redirect with a time in its query in a person’s tab and a new window',
      async (t) => {
        // Register a harmless handler in just this browser's disposable home.
        const home = t.bench.product.env['HOME']!;
        const apps = path.join(home, '.local/share/applications');
        mkdirSync(apps, { recursive: true });
        mkdirSync(path.join(home, '.config'), { recursive: true });
        writeFileSync(
          path.join(apps, 'meeting.desktop'),
          '[Desktop Entry]\nName=Meeting\nType=Application\nExec=/bin/true %u\nMimeType=x-scheme-handler/tabctl-meeting;\n',
        );
        writeFileSync(
          path.join(home, '.config/mimeapps.list'),
          '[Default Applications]\nx-scheme-handler/tabctl-meeting=meeting.desktop;\n',
        );
        for (const way of ['popup', 'meeting']) {
          const m = await mine(t, '/own');
          const r = await t.run(`await page.click('#${way}', { noWaitAfter: true }); await sleep(700)`, { tab: m.tab });
          t.is(r.told.split(MEETING).length === 2, 'the whole redirect address once', r.text);
          t.has(r.told, /may have asked.*(?:check|verify)/i, 'a possible prompt and recovery');
          t.hasNot(r.told, /That was not done|may have missed/, 'no claim that it was blocked or second warning');
          await close(t, m);
        }
        t.is(t.hits('/meeting').length === 2, 'one request per click', t.hits('/meeting').length);
      },
      { alone: true },
    ),
  ],
});
