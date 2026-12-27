// Links that would open an app. None opens, the agent gets the whole address, and the tab goes on.
import type { ServerResponse } from 'node:http';
import { check, js, set } from '../support/checks.ts';
import { AFTER, FILLER, goesOn, page, press } from '../support/site/kit.ts';
import type { Hit } from '../support/site/server.ts';

const APP = `zoommtg://zoom.example/join?confno=12345&pwd=x%20y&end=yes`;
const LONG = `${APP}&more=${'long'.repeat(100)}`;
const MAIL = 'mailto:someone@example.com?subject=Hello%20there&body=One%3A%20two';
const LINK = (id: string, more: string) => `<button id="${id}" onclick="${more}">${id}</button>`;

const APPS = {
  '/apps': page(
    'Apps',
    `${FILLER}${AFTER}<a id="link" href="${APP}">Join</a> <a id="blank" target="_blank" href="${APP}">Join in a new tab</a> <a id="mail" href="${MAIL}">Write</a>
       ${LINK('place', 'location.href = app')}${LINK('frame', "const f = document.createElement('iframe'); f.src = app; document.body.append(f)")}
       <a id="far-too-long" href="${LONG}">Long</a>${LINK('window', 'window.open(app)')}${LINK('late', 'setTimeout(() => { location.href = app }, 400)')}
       <a id="server" href="/to-app">Join by the server</a> <a id="server-blank" target="_blank" href="/to-app">Join by the server, new tab</a>
       <form action="/to-app" method="post"><button id="form">Join by a form</button></form>
       <button id="server-frame" onclick="const f = document.createElement('iframe'); f.src = '/to-app'; document.body.append(f)">Frame of the server</button>
       <script>const app = ${js(APP)}</script>`,
  ),
};
const TO_APP = { '/to-app': (_: Hit, res: ServerResponse) => void res.writeHead(302, { location: APP }).end() };
const byWayOf = (way: string) =>
  check(`an app link by way of "${way}": not opened, the agent gets the whole address`, async (t) => {
    const r = await t.run(press(t, '/apps', way));
    t.is(r.told.includes(APP), 'the whole address', r.told);
    await goesOn(t, r);
    const { url = '' } = (await t.witness.tab(r.tab)) ?? {};
    t.has(url, /\/apps\?/, 'the tab is still at its page');
  });

export const appLinks = set('app-links', {
  options: { atOnce: 4 },
  pages: APPS,
  routes: TO_APP,
  checks: [
    ...['link', 'blank', 'place', 'frame', 'window', 'late', 'server', 'server-blank', 'form'].map(byWayOf),
    check('an app link of 500 letters: the whole address too', async (t) => {
      const r = await t.run(press(t, '/apps', 'far-too-long'));
      t.is(r.told.includes(LONG), 'the whole address', r.told);
    }),
    check('a mail link: the same', async (t) => {
      const r = await t.run(press(t, '/apps', 'mail'));
      t.is(r.told.includes(MAIL), 'the address', r.told);
      await goesOn(t, r);
    }),
    check('open() of an address that leads to an app says where it leads', async (t) => {
      const r = await t.run(`await open(${js(t.page('/to-app'))}); return 'opened'`);
      t.is(r.text.includes('zoommtg://zoom.example/join'), 'the address', r.text);
    }),
  ],
});

/** By itself: a browser that ends here takes no other check with it. */
export const appLinksInFrames = set('app-links-in-frames', {
  pages: APPS,
  routes: TO_APP,
  checks: [byWayOf('server-frame')],
});
