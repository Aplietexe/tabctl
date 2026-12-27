// The ways in which pages ask for a login. What the server got is the judge.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ADA, type Done, inMemory, LIMIT, oneWorld } from './start.ts';
import { CODE, form, type Host, html, PASSWORD, USER } from './site.ts';

const WELCOME = html('Welcome', '<p>3 new messages</p>');
const right = (fields: Readonly<Record<string, string>>): boolean =>
  ['user', 'password', 'code'].every((name) => {
    const typed = fields[name];
    return typed === undefined || typed === ADA[name as keyof typeof ADA];
  });
/** Six fields for one digit each. `more`: what the page does after each one. */
const boxes = (more: string): string =>
  form('/in', '<input name="code" type="hidden">').replace(
    '<button>',
    `${Array.from({ length: 6 }, (_, index) => `<input class="box" maxlength="1" aria-label="Digit ${index + 1}">`).join('')}<button>`,
  ) +
  `<script>
     const boxes = [...document.querySelectorAll('.box')];
     const f = document.forms[0];
     const join = () => (f.elements.code.value = boxes.map(({ value }) => value).join(''));
     f.onsubmit = join;
     for (const [index, box] of boxes.entries()) box.oninput = () => { boxes[index + 1]?.focus(); join(); ${more} };
   </script>`;
/** A page that is built by its script, and never loads another. */
const built = (steps: readonly string[], waits: number, server: number): string =>
  `<main></main><script>
     const steps = ${JSON.stringify(steps)};
     const got = {};
     const show = (step) => {
       document.querySelector('main').innerHTML = '<div role="form">' + steps[step] + '<button>Next</button></div>';
       const go = async () => {
         for (const { name, value } of document.querySelectorAll('input')) got[name] = value;
         document.querySelector('main').innerHTML = '<p>One moment</p>';
         await fetch('/slow?page=' + page + '&step=' + step + '&ms=${server}', { method: 'POST', body: new URLSearchParams(got) });
         if (step + 1 < steps.length) setTimeout(show, ${waits}, step + 1);
         else document.querySelector('main').textContent = 'Your things';
       };
       document.querySelector('button').onclick = go;
       document.querySelector('main').onkeydown = ({ key }) => key === 'Enter' && go();
     };
     setTimeout(show, ${waits}, 0);
   </script>`;

const here = oneWorld({
  '/': () => html('Nothing', '<p>There is no form here.</p>'),
  '/in': (_, fields) =>
    right(fields)
      ? WELCOME
      : html('Sign in', `<p role="alert">That "password" is wrong</p>${form('/in', USER + PASSWORD)}`),
  '/slow-in': async () => {
    await new Promise((done) => setTimeout(done, 6_000));
    return WELCOME;
  },
  '/slow': async (url) => {
    await new Promise((done) => setTimeout(done, Number(url.searchParams.get('ms') ?? 300)));
    return '';
  },
  '/one': () => html('Sign in', form('/in', USER + PASSWORD)),
  '/slow-server': () => html('Sign in', form('/slow-in', USER + PASSWORD)),
  '/refuses': () => html('Sign in', form('/refused', USER + PASSWORD)),
  '/refused': () =>
    html('Sign in', `<p class="error">Wrong password, <b>try again</b></p>${form('/refused', USER + PASSWORD)}`),
  '/refuses-in-place': () =>
    html(
      'Sign in',
      `${form('/in', `${USER}${PASSWORD}`, 'onsubmit="return no()"')}<p id="says" role="alert"></p>
       <script>const no = () => { tell('sent'); setTimeout(() => { says.textContent = 'No such person'; document.forms[0].reset() }, 700); return false }</script>`,
    ),
  '/steps': () => html('Who', form('/steps/2', USER)),
  '/steps/2': () => html('Password', form('/steps/3', `<p>${ADA.user}</p>${PASSWORD}`)),
  '/steps/3': () => html('Code', form('/in', CODE)),
  '/shows-user': () => html('Password', form('/in', `<input name="user" readonly value="${ADA.user}">${PASSWORD}`)),
  '/built': () => html('App', built([USER, PASSWORD, CODE], 400, 300)),
  '/built-by-a-slow-server': () => html('App', built([USER, PASSWORD, CODE], 700, 2_500)),
  '/apart': () =>
    html(
      'Sign in',
      `${USER}${form('/in', `<input type="hidden" name="user">${PASSWORD}`, 'onsubmit="this.user.value = document.querySelector(\'input\').value"')}`,
    ),
  '/all-at-once': () => html('Sign in', form('/in', USER + PASSWORD + CODE)),
  '/boxes': () => html('Code', boxes('')),
  '/boxes-by-themselves': () => html('Code', boxes('if (index === 5) f.requestSubmit()')),
  '/traps': () =>
    html(
      'Sign in',
      form(
        '/in',
        `<div style="position:absolute;left:-5000px"><label>User name <input name="lure1"></label></div>
         <input name="lure2" type="password" style="display:none"><div style="height:0;overflow:hidden"><input name="lure3" type="email"></div>
         ${USER}<label>Password <input name="password" type="text"></label><label><input type="checkbox" checked> Show password</label>`,
      ) + form('/in', '<label>Email <input name="email" type="email"></label>', 'id="newsletter" name="subscribe"'),
    ),
  '/changes-password': () =>
    html(
      'Change',
      form(
        '/in',
        `${PASSWORD}<label>New password <input name="new1" type="password"></label><label>Again <input name="new2" type="password"></label>`,
      ),
    ),
  '/late': () =>
    html(
      'Sign in',
      `<main>${form('/in', USER + PASSWORD)}</main><script>
        // as frameworks do when they take over what the server drew
        addEventListener('load', () => setTimeout(() => (document.querySelector('main').innerHTML += ''), 60));
        document.addEventListener('input', () => { if (!window.once) { once = 1; document.querySelector('main').innerHTML += '' } });</script>`,
    ),
  '/held-back': () =>
    html(
      'Sign in',
      `${form('/in', USER + PASSWORD)}<script>
        const button = document.querySelector('button'); button.disabled = true;
        let later;
        document.addEventListener('input', () => { clearTimeout(later); later = setTimeout(() => (button.disabled = false), 1_500) })</script>`,
    ),
  '/takes-it-out': () =>
    html(
      'Sign in',
      // As text: in a field for passwords the other extension cuts the connection, and then all is typed again anyway.
      `${form('/in', USER + PASSWORD.replace('type="password"', ''))}<script>
        const { user, password } = document.forms[0];
        password.addEventListener('input', () => (user.value = ''), { once: true });</script>`,
    ),
  '/slow-in-place': () =>
    html(
      'Sign in',
      `${form('/slow-in', USER + PASSWORD, 'onsubmit="void send(this); return false"')}<script>
        const send = async (form) => {
          const answer = await fetch(form.action, { method: 'POST', body: new URLSearchParams(new FormData(form)) });
          document.body.innerHTML = '<h1>Welcome</h1>';
        };</script>`,
    ),
  '/on-its-way': () =>
    html('One moment', '<script>setTimeout(() => (location.href = "{{uni}}/one?page={{page}}"), 300)</script>'),
  '/closes': () => html('Sign in', form('/closed', USER + PASSWORD)),
  '/closed': () => html('Done', '<script>close()</script>'),
  '/no-form': () => html('Sign in', `${USER}${PASSWORD}<button onclick="tell('clicked')">Go</button>`),
  '/shadow': () =>
    html(
      'Sign in',
      `<my-login></my-login><script>
        document.querySelector('my-login').attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(form('/in', USER + PASSWORD))};
      </script>`,
    ),
  '/framed': (url) =>
    html(
      'Framed',
      `<iframe width="500" height="300" src="{{uni}}${url.searchParams.get('path') ?? ''}?page={{page}}"></iframe>`,
    ),
});

const at = async (path: string, host: Host = 'uni.localhost', settings: Parameters<typeof here.login>[1] = {}) => {
  const name = here.site.name();
  const page = await here.agent.open(here.site.url(host, path, name));
  const done = await here.login(page, settings);
  const sent = here.site.sent(name).map(({ fields }) => fields);
  return { name, page, done, sent };
};
const both = { user: ADA.user, password: ADA.password };
const filled = ({ facts }: Done) =>
  facts.map((fact) => (fact.is === 'filled in' ? [...fact.filled, fact.next.is] : [fact.is]));

const once: readonly [why: string, path: string, got: Readonly<Record<string, string>>][] = [
  ['user name and password at once', '/one', both],
  ['the user name is there already', '/shows-user', both],
  ['the user name outside the form', '/apart', both],
  ['with the code on the same page', '/all-at-once', { ...both, code: ADA.code }],
  [
    'fields that no person sees, a password that is shown, a newsletter',
    '/traps',
    { ...both, lure1: '', lure2: '', lure3: '' },
  ],
  ['a field for a new password stays empty', '/changes-password', { password: ADA.password, new1: '', new2: '' }],
  ['the page builds its form again before and while it is filled in', '/late', both],
  ['the page takes the user name out again', '/takes-it-out', both],
  ['the button comes later than the text', '/held-back', both],
  ['a server that takes 6 seconds', '/slow-server', both],
  ['the same without leaving the page', '/slow-in-place', both],
  ['inside a component of the page', '/shadow', both],
  ['in a frame of its own site', '/framed?path=/one', both],
  ['six fields for a code', '/boxes', { code: ADA.code }],
  ['six fields that send themselves', '/boxes-by-themselves', { code: ADA.code }],
];
describe('ways to ask', { concurrency: 6 }, () => {
  for (const [why, path, got] of once)
    test(why, LIMIT, async () => {
      const { done, sent, page } = await at(path);
      assert.deepEqual(sent, [got], done.text);
      assert.equal(done.error, undefined, done.text);
      assert.match(done.text, /does not ask for it any more.*Check that it worked/);
      assert.doesNotMatch(done.text, /signed in/i);
      await page.close();
    });

  test('user name, password and code, each on a page of its own', LIMIT, async () => {
    const name = here.site.name();
    const paths = (): string[] => here.site.sent(name).map(({ path }) => path);
    const page = await here.agent.open(here.site.url('uni.localhost', '/steps', name));
    let before: string[] = [];
    const secrets: string[] = [];
    const done = await here.login(page, {
      secret: (text) => void secrets.push(text),
      vault: (vault) => ({
        ...vault,
        code: (...asked) => {
          before = paths();
          return vault.code(...asked);
        },
      }),
    });
    assert.deepEqual(
      here.site.sent(name).map(({ fields }) => fields),
      [{ user: ADA.user }, { password: ADA.password }, { code: ADA.code }],
      done.text,
    );
    assert.deepEqual(before, ['/steps/2', '/steps/3'], 'the code is read after the password was sent');
    assert.deepEqual(secrets, [ADA.password, ADA.code]);
    assert.deepEqual(filled(done), [['user name', 'password', 'code', 'asks no more']]);
    assert.match(done.text, /"ada@uni"/);
    await page.close();
  });

  for (const [why, path] of [
    ['', '/built'],
    [', and shows what its slow server said only a moment later', '/built-by-a-slow-server'],
  ] as const)
    test(`the same in one page that is built by its script${why}`, LIMIT, async () => {
      const { done, sent, page } = await at(path);
      assert.deepEqual(sent.at(-1), { ...both, code: ADA.code }, done.text);
      assert.equal(sent.length, 3);
      assert.deepEqual(filled(done), [['user name', 'password', 'code', 'asks no more']]);
      await page.close();
    });

  test('a page that is still on its way to the site', LIMIT, async () => {
    const { done, sent, page } = await at('/on-its-way', 'evil.localhost', { vault: inMemory(here) });
    assert.deepEqual(sent, [both], done.text);
    await page.close();
  });

  test('a wrong password is sent once, and what the page says stands in quotes', LIMIT, async () => {
    for (const [path, says] of [
      ['/refuses', '"Wrong password, try again"'],
      ['/refuses-in-place', '"No such person"'],
    ] as const) {
      const { name, done, sent, page } = await at(path);
      assert.ok(done.text.includes(`the page still asks, and says ${says}`), done.text);
      assert.equal(done.error, 'nobody is signed in');
      assert.equal(sent.length + here.site.told(name).length, 1);
      await page.close();
    }
  });

  test('a page whose Enter does nothing: said, and nothing is claimed', LIMIT, async () => {
    const { name, done, page } = await at('/no-form');
    assert.deepEqual(filled(done), [['user name', 'password', 'still asks']]);
    assert.equal(done.error, 'nobody is signed in');
    // what an agent does then
    await page.getByRole('button', { name: 'Go' }).click();
    await here.site.wait(name, 'clicked');
    assert.equal(await page.getByLabel('Password').inputValue(), ADA.password);
    await page.close();
  });

  test('a window for signing in that closes when it is done', LIMIT, async () => {
    const name = here.site.name();
    const opener = await here.agent.open(here.site.url('uni.localhost', '/', name));
    const [popup] = await Promise.all([
      opener.waitForEvent('popup'),
      opener.evaluate(
        (url) => void open(url, '', 'width=500,height=600'),
        here.site.url('uni.localhost', '/closes', name),
      ),
    ]);
    const done = await here.login(popup);
    assert.deepEqual(
      here.site.sent(name).map(({ fields }) => fields),
      [both],
    );
    assert.deepEqual(filled(done), [['user name', 'password', 'tab closed']]);
    assert.equal(done.error, undefined, done.text);
    await opener.close();
  });

  test('a code is asked for and none is saved', LIMIT, async () => {
    const { done, sent, page } = await at('/steps', 'bare.localhost');
    assert.deepEqual(sent, [{ user: 'bob' }, { password: 'bob bob bob' }]);
    assert.deepEqual(filled(done), [['user name', 'password', 'no code saved']]);
    assert.equal(done.error, 'nobody is signed in');
    await page.close();
  });

  test('nothing to fill in: no form, none saved, several, a name that is not there', LIMIT, async () => {
    const cases: readonly [path: string, host: Host, name: string | undefined, says: RegExp][] = [
      ['/', 'uni.localhost', undefined, /no field for a user name or password/],
      ['/one', 'evil.localhost', undefined, /no login is saved for "evil\.localhost".*"University"/],
      ['/one', 'shop.localhost', undefined, /"Shop one" \(user "one"\).*"Shop two"/],
      ['/one', 'uni.localhost', 'Shop three', /no saved login has the name or user "Shop three".*"Shop two"/],
    ];
    await Promise.all(
      cases.map(async ([path, host, name, says]) => {
        const { done, sent, page } = await at(path, host, name === undefined ? {} : { name });
        assert.match(done.text, says);
        assert.equal(done.error, 'nobody is signed in');
        assert.deepEqual(sent, []);
        await page.close();
      }),
    );
    const { done, sent, page } = await at('/one', 'shop.localhost', { name: 'shop two' });
    assert.deepEqual(sent, [{ user: 'two', password: 'two two two' }], done.text);
    await page.close();
  });
});
