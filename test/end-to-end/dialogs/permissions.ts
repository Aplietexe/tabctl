// A page asks for the location, notifications or the clipboard. It waits, and the agent hears what for and how to
// allow it.
import { check, js, set } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import { reply } from '../support/site/server.ts';
import { until } from '../support/wait.ts';
import { numberOf } from '../support/witness.ts';

const ask = (id: string, code: string) => `<button id="${id}" onclick="ask((say) => ${code})">${id}</button>`;
/** The page's own record: which load of it, which request, what came of it. */
const ASKING = `<script>
  const LOAD = String(Math.random()).slice(2, 8);
  let asked = 0;
  const ask = (start) => { const n = ++asked, say = (x) => tell('state', LOAD + '.' + n + ' ' + x); say('asks'); start(say) };
</script>`;
const WHAT = [
  { id: 'place', setting: 'location', words: /location/i, right: /at 4/ },
  { id: 'notify', setting: 'notifications', words: /notification/i, right: /granted/ },
  { id: 'paste', setting: 'clipboard', words: /clipboard/i, right: /read/ },
];
const CAMERA = `<script>navigator.mediaDevices.getUserMedia({video:true}); parent.postMessage('waiting', '*')</script>`;
const frame = (source: string) =>
  page(
    'Frame',
    `
  <script>onmessage = () => document.title = 'Waiting'</script>
  <iframe allow="camera" ${source}></iframe>${FILLER}`,
  );
const FIRST = {
  frame: 'camera',
  'other-frame': 'camera',
  srcdoc: 'camera',
  external: 'microphone',
  bundle: 'clipboard',
};

export const permissions = set('permissions', {
  // One setting for the whole site: they must not overlap.
  options: { atOnce: 1, browserArgs: ['--use-fake-device-for-media-stream'] },
  routes: {
    '/mic.js': (_, res) =>
      reply(
        res,
        200,
        "navigator.mediaDevices.getUserMedia({audio:true}); document.title = 'Waiting'",
        'text/javascript',
      ),
  },
  pages: {
    '/asks': page(
      'Asks',
      `${FILLER}${ASKING}${ask('place', "navigator.geolocation.getCurrentPosition((p) => say('at ' + p.coords.latitude), (e) => say('refused ' + e.message))")}
       ${ask('notify', 'Notification.requestPermission().then(say)')}
       ${ask('paste', "navigator.clipboard.readText().then(() => say('read'), (e) => say('refused ' + e.name))")}
       <button id="after" onclick="tell('after')">After</button>`,
    ),
    '/early-paste': {
      title: 'Early paste',
      bare: true,
      body: `<!doctype html><title>Starting</title><script>
        navigator.clipboard.readText().then(() => document.title = 'Read', e => document.title = e.name);
        document.title = 'Waiting';
      </script>${FILLER}`,
    },
    '/paste-later': page(
      'Paste later',
      `<script>function paste() { return navigator.clipboard.readText() }</script>${FILLER}`,
    ),
    '/frame': frame('src="/camera"'),
    '/other-frame': ({ host }) => frame(`src="http://localhost:${host.split(':')[1]}/camera"`),
    '/srcdoc': frame(`srcdoc="${CAMERA}"`),
    '/camera': { title: 'Camera', bare: true, body: CAMERA },
    '/external': page('External', `<script src="/mic.js"></script>${FILLER}`),
    '/bundle': page(
      'Bundle',
      `<script>/*${'x'.repeat(100_000)}*/navigator.clipboard.readText(); document.title = 'Waiting'</script>${FILLER}`,
    ),
    '/gap': page(
      'Gap',
      `${FILLER}<input id="secret" type="password"><button id="go">Go</button>
      <script>go.onclick = () => {
        secret.focus();
        window.askNow = () => {
          navigator.mediaDevices.getUserMedia({video:true}).then(() => tell('allowed'), () => tell('denied'));
          tell('asked');
        };
      }</script>`,
    ),
    '/asks-at-once': page(
      'Asks at once',
      `${FILLER}${ASKING}<script>ask((say) => Notification.requestPermission().then(say))</script>`,
    ),
  },
  checks: [
    ...Object.entries(FIRST).map(([way, permission]) =>
      check(`a permission in the first script (${way})`, async (t) => {
        const r = await t.run(`await page.goto(${js(t.page('/' + way))})`);
        await until('the page called the API', async () => (await t.witness.tab(r.tab))?.title === 'Waiting');
        const observed = t.bench.gate
          .log()
          .some(
            ({ message }) =>
              'event' in message &&
              message.is.on === 'asks' &&
              message.is.tab === numberOf(r.tab) &&
              message.is.what === permission,
          );
        t.has(r.told, new RegExp(`contentSettings[.]${permission}.*(?:again|reload)`), 'how to allow it');
        if (observed) t.hasNot(r.told, /may have asked/, 'a known request');
        else t.has(r.told, /may have asked/, 'only a possibility');
        const later = await t.run('return page.title()', { tab: r.tab });
        t.hasNot(later.told, /contentSettings/, 'only reported once');
      }),
    ),
    check('a permission while a password manager disconnects the debugger', async (t) => {
      const { tab } = await t.run(`await page.goto(${js(t.page('/gap'))})`);
      // The other extension adds its frame on focus. Hold the reconnect until the page has asked.
      const held = await t.bench.gate.when({ to: 'extension', op: 'attach', tab: numberOf(tab) }, { does: 'hold' });
      const answer = t.run("await page.click('#go'); return page.title()", { tab });
      try {
        await held.caught;
        await t.witness.page(tab, 'askNow()');
        t.is(await t.heard('asked'), 'the page asked while disconnected');
      } finally {
        held.release();
      }
      const r = await answer;
      t.has(r.told, /may have missed.*(?:check|verify)/i, 'uncertainty and recovery');
      t.hasNot(r.told, /contentSettings/, 'the request was not observed');
      t.is(!t.told('allowed').length && !t.told('denied').length, 'the camera request is still waiting', r.text);
      t.is(t.told('click').length === 1, 'the page got one click', t.told('click'));
    }),
    check('a clipboard request in the first script is reported before any click', async (t) => {
      const origin = js(`${t.site.url}/*`);
      const change = (setting: string) =>
        `await chrome('contentSettings.clipboard.set', { primaryPattern: ${origin}, setting: ${js(setting)} })`;
      await t.run(change('ask'));
      const r = await t.run(`await page.goto(${js(t.page('/early-paste'))})`);
      t.has(r.told, /clipboard.*contentSettings.*(?:again|reload)/i, 'permission and recovery');
      const title = async () => (await t.witness.tab(r.tab))?.title;
      t.is((await title()) === 'Waiting', 'the page has asked and is waiting', r.text);
      try {
        const next = await t.run(`${change('allow')}; await page.reload()`, { tab: r.tab });
        await until('the page read the clipboard after reload', async () => (await title()) === 'Read');
        t.hasNot(next.told, /contentSettings\.clipboard/, 'no question after allowing the read');
      } finally {
        await t.run(change('ask'));
      }
    }),
    check('defining a clipboard read without calling it raises no warning', async (t) => {
      const r = await t.run(`await page.goto(${js(t.page('/paste-later'))})`);
      t.is(r.ok && (await t.witness.tab(r.tab))?.title.startsWith('Paste later') === true, 'the page loaded', r.text);
      t.hasNot(r.told, /clipboard/i, 'the page did not ask');
    }),
    ...WHAT.map(({ id, setting, words, right }) =>
      check(
        `${setting}: the page waits, the agent is told how to allow it, and then the page can have it`,
        async (t) => {
          const states = () => t.told('state').map((x) => String(x.data));
          const place = 'await context.setGeolocation({ latitude: 4.6, longitude: -74 });';
          const r = await t.run(
            `${place} await page.goto(${js(t.page('/asks'))}); await page.click('#${id}'); await sleep(700); await page.click('#after')`,
          );
          t.is(states().length === 1, 'the page waits', states());
          t.is(await t.heard('after'), 'and can be used meanwhile', r.text);
          t.has(r.told, words, 'what it asks for');
          t.has(r.told, /contentSettings/, 'and how to allow it');
          const allow = `await chrome('contentSettings.${setting}.set', { primaryPattern: ${js(`${t.site.url}/*`)}, setting: 'allow' }); await sleep(1500); return 'allowed'`;
          await t.run(allow, { tab: r.tab });
          // The request that waits need not be answered. But then the agent has to know that it must ask again.
          t.is(states().length > 1 || /again|reload/i.test(r.told), 'told that the page has to ask again', r.told);
          const first = states()[0]?.split('.')[0] ?? '';
          // With a request pending, Chrome leaves a second location request unanswered and refuses the clipboard.
          const again = await t.run(`${place} await page.reload(); await page.click('#${id}'); await sleep(1500)`, {
            tab: r.tab,
          });
          const later = states().filter((x) => !x.startsWith(first));
          t.is(later.length === 2 && right.test(later[1] ?? ''), 'asked again, the page has it', {
            states: states(),
            text: again.text,
          });
        },
      ),
    ),
    check('a page that asks before anyone has clicked: notifications in its first script', async (t) => {
      await t.run(
        `await chrome('contentSettings.notifications.set', { primaryPattern: ${js(`${t.site.url}/*`)}, setting: 'ask' }); return 1`,
      );
      const r = await t.run(`await page.goto(${js(t.page('/asks-at-once'))}); await sleep(1000); return 'done'`);
      t.has(r.told, /notification/i, 'what it asks for');
    }),
  ],
});
