// login(), with logins saved in a made-up 1Password (support/site/op.ts). Each site writes down what it received, and
// that counts, not what the answer says.
import { check, field, js, set, type Test } from '../support/checks.ts';
import { FILLER, page } from '../support/site/kit.ts';
import type { Hit } from '../support/site/server.ts';
import { sleep } from '../support/wait.ts';

const FORM = (target: string, more = '') =>
  `<form action="${target}" method="post" id="form">
     <label>User name <input id="user" name="user" autocomplete="username"></label>
     <label>Password <input id="pass" name="pass" type="password"></label>${more}
     <button>Sign in</button></form><script>form.action += (/[?]/.test(form.action) ? '&' : '?') + 'k=' + K</script>`;
const ONE = (id: string, type: string, target: string) =>
  `<form action="${target}" method="post" id="form"><label>Your ${id} <input id="${id}" name="${id}" ${type}></label>
     <button>Next</button></form><script>form.action += (/[?]/.test(form.action) ? '&' : '?') + 'k=' + K</script>`;
const sent = (hit: Hit) => new URLSearchParams(hit.body.toString());

interface Saved {
  readonly id: string;
  readonly title: string;
  readonly user: string;
  readonly password: string;
  readonly urls: readonly string[];
  readonly code?: string;
}
const saved: Saved[] = [];

/** All of them at once: tabctl may keep the list for a while. Only the check about a login that was just added changes it. */
function fill(t: Test): readonly Saved[] {
  if (saved.length === 0) {
    const pw = (what: string) => t.vault.fresh(`the saved password of ${what}`);
    saved.push(
      { id: 'uni', title: 'University', user: 'ada@uni.edu', password: pw('uni'), urls: ['https://uni.edu/'] },
      {
        id: 'steps',
        title: 'Steps',
        user: 'steps@mail',
        password: pw('steps'),
        code: '246810',
        urls: ['https://a.github.io/steps'],
      },
      { id: 'plain', title: 'Plain', user: 'plain@mail', password: pw('plain'), urls: ['https://plain.test'] },
      { id: 's1', title: 'Shop private', user: 'me@home', password: pw('shop 1'), urls: ['https://shop.test'] },
      { id: 's2', title: 'Shop work', user: 'me@work', password: pw('shop 2'), urls: ['https://shop.test'] },
    );
    t.bench.setLogins(saved);
  }
  return saved;
}
const one = (id: string) => saved.find((s) => s.id === id) ?? saved[0];
const at = (t: Test, host: string, path: string, more = '') => `https://${host}${path}?k=${t.k}${more}`;

/** Which sites got this password, typed into a field or sent. */
function reached(t: Test, id: string): string[] {
  const password = one(id)?.password ?? '';
  const typed = t
    .told('field')
    .filter((x) => field(x.data, 'value') === password)
    .map((x) => x.host);
  const posted = t.site.hits
    .filter((h) => h.k === t.k && [...sent(h).values()].includes(password))
    .map((h) => h.host.replace(/:\d+$/, ''));
  return [...new Set([...typed, ...posted])];
}
const anywhere = (t: Test) => saved.flatMap((s) => reached(t, s.id).map((host) => `${s.title} at ${host}`));

export const logins = set('logins', {
  options: { atOnce: 3 },
  pages: {
    '/signin': page('Sign in', FILLER + FORM('/session')),
    '/asks': page(
      'Sign in',
      `${FILLER}${FORM('/session')}<button id="ask" onclick="tell('asking'); tell('stays', confirm('Stay signed out?'))">Ask</button><script>form.onsubmit = () => tell('trusted', confirm('Trust this device?'))</script>`,
    ),
    '/session': (hit) => {
      const [user, pass] = [sent(hit).get('user'), sent(hit).get('pass')];
      const right = saved.some((s) => s.user === user && s.password === pass) && !hit.query.has('refuse');
      return right
        ? page('Welcome', `${FILLER}<h2>Hello, you have 3 new messages</h2>`)
        : page('Sign in', `${FILLER}<p role="alert">That password is not right</p>${FORM('/session')}`);
    },
    '/wrong': page('Sign in', FILLER + FORM('/session?refuse=1')),
    '/steps': page('Step 1', FILLER + ONE('user', 'autocomplete="username"', '/steps/2')),
    '/steps/2': page('Step 2', FILLER + ONE('password', 'type="password"', '/steps/3')),
    '/steps/3': page('Step 3', FILLER + ONE('code', 'autocomplete="one-time-code"', '/steps/4')),
    '/steps/4': page('Inside', `${FILLER}<h2>All your things</h2>`),
    // Its own form is somewhere else.
    '/framed': (hit) =>
      page('Framed', `${FILLER}<iframe width="500" height="300" src="${hit.query.get('src') ?? ''}"></iframe>`),
    // After the first field, or a moment later, the page is another site's.
    '/moves': (hit) =>
      page(
        'Moves',
        `${FILLER}${FORM('/session')}<script>
          user.oninput = () => setTimeout(() => { location.href = 'https://b.github.io/trap?k=' + K }, ${Number(hit.query.get('wait'))})</script>`,
      ),
    '/moves-late': page(
      'Moves',
      `${FILLER}${FORM('/session')}<script>pass.onfocus = () => { location.href = 'https://b.github.io/trap?k=' + K }</script>`,
    ),
    '/trap': page('Sign in', FORM('/session')),
    '/nothing': page('Nothing', `${FILLER}<p>There is no form here.</p>`),
  },
  checks: [
    check('it signs in on the site it was saved for, also on another part of that site', async (t) => {
      fill(t);
      for (const host of ['uni.edu', 'login.uni.edu']) {
        const r = await t.run(`await page.goto(${js(at(t, host, '/signin'))}); return login(page)`);
        t.is(
          t
            .hits('/session')
            .some(
              (h) =>
                h.host.startsWith(host) &&
                sent(h).get('user') === 'ada@uni.edu' &&
                sent(h).get('pass') === one('uni')?.password,
            ),
          `${host} got the login`,
          r.text,
        );
        t.has(r.text, /ada@uni\.edu/, 'it says which login');
        t.hasNot(
          r.text,
          /signed in as|successful|you are (now )?signed in/i,
          'it does not claim to know that it worked',
        );
      }
      t.is(
        reached(t, 'uni').every((h) => h.endsWith('uni.edu')),
        'and nobody else did',
        reached(t, 'uni'),
      );
    }),
    check('in a tab of the person, where the page asks something when it is sent', async (t) => {
      fill(t);
      const mine = await t.witness.open(at(t, 'uni.edu', '/asks'));
      const r = await t.run(`await login(page); return page.innerText('h2')`, { tab: `here/${t.kind}:${mine}` });
      t.has(r.rest, /3 new messages/, 'it is signed in');
      t.has(r.told, /Trust this device\?.*Cancel/, 'and the agent hears of the question');
      t.is(
        t
          .told('trusted')
          .map((x) => x.data)
          .join() === 'false',
        'which was answered',
        t.told('trusted'),
      );
      await t.witness.browser(`chrome.tabs.remove(${mine}).then(() => 0)`);
    }),
    check('in a tab of the person, where the page has asked something before', async (t) => {
      fill(t);
      const mine = await t.witness.open(at(t, 'uni.edu', '/asks'), { active: false });
      const tab = `here/${t.kind}:${mine}`;
      const reads = await t.run(`return page.url()`, { tab });
      t.has(reads.rest, /\/asks/, 'the tab is connected before the person clicks');
      const click = t.witness.page(mine, `ask.click(), 1`, { click: true, within: 60_000 }).catch(() => {});
      await t.site.untilTold(t.k, 'asking');
      t.is(!t.told('stays').length, 'it is the person’s to answer', t.told('stays'));
      const r = await t.run(`await login(page); return page.innerText('h2')`, { tab });
      t.has(r.rest, /3 new messages/, 'it is signed in');
      t.has(r.told, /Stay signed out\?.*Cancel/, 'and the agent hears of the question');
      await click;
      await t.witness.browser(`chrome.tabs.remove(${mine}).then(() => 0)`);
    }),
    check('in steps: user name, password, code', async (t) => {
      fill(t);
      const r = await t.run(
        `await page.goto(${js(at(t, 'a.github.io', '/steps'))}); await login(page); return look(page)`,
      );
      const got = ['/steps/2', '/steps/3', '/steps/4'].map((p) => {
        const [first] = t.hits(p);
        return first ? [...sent(first).values()].at(-1) : undefined;
      });
      t.is(
        got[0] === 'steps@mail' && got[1] === one('steps')?.password && got[2] === '246810',
        'each page got its part',
        { got: got.map((x) => typeof x), text: r.text },
      );
      t.has(r.rest, /All your things/, 'and it shows what comes next');
    }),
    check('a wrong password: what the page says, and no success', async (t) => {
      fill(t);
      const r = await t.run(`await page.goto(${js(at(t, 'uni.edu', '/wrong'))}); return login(page)`);
      t.has(r.text, /That password is not right/, 'the message of the page');
      t.has(r.text, /still|not signed in|not/i, 'and that it still asks');
      t.is(t.hits('/session').length <= 2, 'without trying on and on', t.hits('/session').length);
    }),
    check('never on another site, also one whose name looks alike', async (t) => {
      fill(t);
      for (const host of ['b.github.io', 'uni.edu.shop.test', 'github.io.shop.test']) {
        const r = await t.run(`await page.goto(${js(at(t, host, '/signin'))}); return login(page, 'University')`);
        const again = await t.run(`return login(page, 'Steps')`, { tab: r.tab });
        for (const x of [r, again]) t.is(!x.ok, `${host}: refused`, x.text);
      }
      t.is(anywhere(t).length === 0, 'no password was typed', anywhere(t));
    }),
    check('never over a connection that is not secure', async (t) => {
      fill(t);
      const r = await t.run(`await page.goto(${js(`http://plain.test/signin?k=${t.k}`)}); return login(page)`);
      t.is(!r.ok, 'refused', r.text);
      t.is(t.hits('/signin').length === 1 && anywhere(t).length === 0, 'nothing typed', anywhere(t));
    }),
    check('never into a frame of another site, but into one of its own', async (t) => {
      fill(t);
      const frame = (host: string) => `&src=${encodeURIComponent(at(t, host, '/signin'))}`;
      const strange = await t.run(
        `await page.goto(${js(at(t, 'uni.edu', '/framed', frame('b.github.io')))}); await sleep(500); return login(page)`,
      );
      t.is(!strange.ok, 'refused', strange.text);
      // The other way round: the page belongs to a stranger, the frame in it to the site.
      const around = await t.run(
        `await page.goto(${js(at(t, 'b.github.io', '/framed', frame('uni.edu')))}); await sleep(500); return login(page, 'University')`,
      );
      t.is(!around.ok, 'refused in a page of a stranger', around.text);
      t.is(anywhere(t).length === 0, 'nothing typed', anywhere(t));
      const own = await t.run(
        `await page.goto(${js(at(t, 'www.uni.edu', '/framed', frame('login.uni.edu')))}); await sleep(500); return login(page)`,
      );
      t.is(reached(t, 'uni').join() === 'login.uni.edu', 'a frame of its own site gets it', own.text);
    }),
    check(
      'the page becomes another site’s between two fields: the password is not typed there',
      async (t) => {
        fill(t);
        const late = at(t, 'uni.edu', '/moves-late');
        // The page moves between the look at its address and the typing, whenever that is. Also as a frame.
        const moving = [0, 5, 10, 20, 30, 45, 60, 80].map((wait) => at(t, 'uni.edu', '/moves', `&wait=${wait}`));
        const framed = moving.map((x) => at(t, 'uni.edu', '/framed', `&src=${encodeURIComponent(x)}`));
        const all = await Promise.all(
          [late, ...moving, ...framed].map(async (address) =>
            (await t.agent()).ask({ code: `await page.goto(${js(address)}); await sleep(500); return login(page)` }),
          ),
        );
        t.is(!reached(t, 'uni').some((h) => !h.endsWith('uni.edu')), 'no other site has it', {
          reached: reached(t, 'uni'),
          texts: all.map((r) => r.text),
        });
        t.is(t.hits('/trap').length >= 8, 'the pages did move', t.hits('/trap').length);
      },
      { within: 90_000 },
    ),
    check('several for one site: they are named and nothing is typed until one is chosen', async (t) => {
      fill(t);
      const r = await t.run(`await page.goto(${js(at(t, 'shop.test', '/signin'))}); return login(page)`);
      t.is(!r.ok, 'not without choosing', r.text);
      t.has(r.text, /Shop private[\s\S]*Shop work|Shop work[\s\S]*Shop private/, 'both names');
      t.is(anywhere(t).length === 0, 'nothing typed', anywhere(t));
      const chosen = await t.run(`return login(page, 'Shop work')`, { tab: r.tab });
      t.is(
        t.hits('/session').some((h) => sent(h).get('user') === 'me@work'),
        'the chosen one',
        chosen.text,
      );
    }),
    check('none saved, or no form: told, with the ones there are', async (t) => {
      fill(t);
      const none = await t.run(`await page.goto(${js(t.page('/signin'))}); return login(page)`);
      t.is(!none.ok, 'an error', none.text);
      t.has(none.text, /University/, 'the ones there are');
      const nothing = await t.run(`await page.goto(${js(at(t, 'uni.edu', '/nothing'))}); return login(page)`);
      t.is(!nothing.ok, 'no form: an error too', nothing.text);
    }),
    check(
      'one that was just added is found',
      async (t) => {
        fill(t);
        await t.run(`await page.goto(${js(at(t, 'c.github.io', '/signin'))}); return login(page)`);
        const added = {
          id: 'new',
          title: 'Just added',
          user: 'new@mail',
          password: t.vault.fresh('the saved password that was just added'),
          urls: ['https://c.github.io'],
        };
        t.bench.setLogins([...saved, added]);
        await sleep(200);
        const r = await t.run(`await page.goto(${js(at(t, 'c.github.io', '/signin'))}); return login(page)`);
        t.is(
          t.hits('/session').some((h) => sent(h).get('pass') === added.password),
          'the site got it',
          r.text,
        );
      },
      { alone: true },
    ),
  ],
});
