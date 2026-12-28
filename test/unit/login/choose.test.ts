import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import { choose, type Login, mayGoTo } from '../../../src/program/login/choose.ts';

const login = (name: string, addresses: readonly string[], user: string | undefined = 'ada'): Login => ({
  id: `id of ${name}`,
  vault: 'v',
  name,
  user,
  addresses,
});

// The addresses are put together from an owner and an ending, so what is right follows from how they were made.
const label = fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/);
const ending = fc.constantFrom('com', 'edu', 'co.uk', 'com.ar', 'github.io', 'pages.dev', 'gov.br');
const site = fc.record({ owner: label.map((name) => `tabctl-${name}`), ending });
const before = fc.array(label, { maxLength: 2 }).map((labels) => labels.map((one) => `${one}.`).join(''));
const after = fc.constantFrom('', '/', '/signin?next=%2F', '/a/b#c', ':8443/login');
const nameOf = ({ owner, ending: end }: { owner: string; ending: string }) => `${owner}.${end}`;

const saved = fc
  .record({ site, before, after, scheme: fc.constantFrom('', 'https://', 'http://') })
  .map((one) => ({ site: one.site, address: `${one.scheme}${one.before}${nameOf(one.site)}${one.after}` }));

/** Addresses that have the name of the site in them, or part of it, and belong to someone else. */
const imitations: ((own: string, evil: string) => string)[] = [
  (own, evil) => `https://login.${own}.${evil}/`,
  (own, evil) => `https://${own}.${evil}/`,
  (own, evil) => `https://${own}@${evil}/`,
  (own, evil) => `https://${own}:443@${evil}/`,
  (own, evil) => `https://${evil}/${own}`,
  (own, evil) => `https://${evil}/?at=https://${own}/`,
  (own, evil) => `https://${evil}/#https://${own}/`,
  (own, evil) => `https://${evil}\\@${own}/`,
  (own) => `https://evil${own}/`,
  (own) => `https://evil-${own}/`,
  (own) => `https://${own}m/`,
  (own) => `https://${own.slice(own.indexOf('.') + 1)}/`,
  (own) => `https://${own.replace('.', '-')}.com/`,
  (own) => `http://${own}/`,
  (own) => `ftp://${own}/`,
  (own) => `about:blank#${own}`,
  (own) => `data:text/html,${own}`,
  (own) => `javascript:'${own}'`,
  (own) => `file://${own}/login.html`,
  () => 'null',
];

test('goes to every secure page of its owner, wherever there', async () => {
  await fc.assert(
    fc.property(saved, before, after, (one, front, back) => {
      const page = `https://${front}${nameOf(one.site)}${back}`;
      assert.deepEqual(choose([login('mine', [one.address])], page), {
        is: 'one',
        login: login('mine', [one.address]),
      });
      assert.ok(mayGoTo(login('mine', [one.address]), page));
    }),
    { numRuns: 500 },
  );
});

test("goes to nobody else, however much of the site's name is in the address", async () => {
  await fc.assert(
    fc.property(saved, site, fc.constantFrom(...imitations), (one, evil, imitate) => {
      const own = nameOf(one.site);
      fc.pre(nameOf(evil) !== own);
      const page = imitate(own, nameOf(evil));
      assert.ok(!mayGoTo(login('mine', [one.address]), page), page);
      for (const asked of [undefined, 'mine']) {
        const { is } = choose([login('mine', [one.address])], page, asked);
        assert.ok(is === 'none saved' || is === 'not secure', `${page} gave ${is}`);
      }
    }),
    { numRuns: 2000 },
  );
});

test('two owners never get what is of the other', async () => {
  await fc.assert(
    fc.property(fc.array(saved, { minLength: 1, maxLength: 6 }), site, before, (all, here, front) => {
      const logins = all.map(({ address }, index) => login(`n${index}`, [address]));
      const own = logins.filter((_, index) => {
        const at = all[index]?.site;
        return at !== undefined && nameOf(at) === nameOf(here);
      });
      const choice = choose(logins, `https://${front}${nameOf(here)}/`);
      const got = choice.is === 'one' ? [choice.login] : choice.is === 'several saved' ? choice.there : [];
      assert.deepEqual(got, own);
    }),
  );
});

const PAGE = 'https://login.uni.edu/in';
const cases: readonly [why: string, logins: readonly Login[], page: string, asked: string | undefined, is: string][] = [
  ['saved for several sites', [login('a', ['https://old.example', 'uni.edu'])], PAGE, undefined, 'one'],
  ['saved for no site', [login('a', [])], PAGE, undefined, 'none saved'],
  ['saved for no site, asked for', [login('a', [])], PAGE, 'a', 'none saved'],
  ['nothing saved', [], PAGE, undefined, 'none saved'],
  ['nothing saved, one asked for', [], PAGE, 'a', 'no such login'],
  ['two of one site', [login('a', ['uni.edu']), login('b', ['uni.edu'])], PAGE, undefined, 'several saved'],
  ['two of one site, by name', [login('a', ['uni.edu']), login('b', ['uni.edu'])], PAGE, 'B ', 'one'],
  ['by its user', [login('a', ['uni.edu'], 'ada'), login('b', ['uni.edu'], 'bob')], PAGE, 'bob', 'one'],
  ['a name that is not there', [login('a', ['uni.edu'])], PAGE, 'c', 'no such login'],
  ['only a part of a name', [login('university', ['uni.edu'])], PAGE, 'uni', 'no such login'],
  ['one name twice, once for here', [login('mail', ['uni.edu']), login('mail', ['mail.example'])], PAGE, 'mail', 'one'],
  ['the login of another site', [login('a', ['bank.example'])], PAGE, 'a', 'not secure'],
  ['a shared domain is not the owner', [login('a', ['jpn.com'])], 'https://a00.jpn.com', undefined, 'none saved'],
  ['its site without https', [login('a', ['uni.edu'])], 'http://login.uni.edu/in', undefined, 'not secure'],
  ['the name of an app', [login('a', ['android://x@edu.uni/'])], 'https://edu.uni/', undefined, 'none saved'],
  ['the name of an app in the form of a site', [login('a', ['app://uni.edu'])], PAGE, undefined, 'none saved'],
  ['this machine without https', [login('a', ['http://localhost:3000'])], 'http://localhost:5000/', undefined, 'one'],
  ['a tab with nothing', [login('a', ['uni.edu'])], 'about:blank', undefined, 'none saved'],
];
for (const [why, logins, page, asked, is] of cases)
  test(`${why}: ${is}`, () => assert.equal(choose(logins, page, asked).is, is));

test('the name of an app is no address, also next to a site', () => {
  const both = login('a', ['android://key@edu.shop/', 'uni.edu']);
  assert.deepEqual([mayGoTo(both, PAGE), mayGoTo(both, 'https://edu.shop/')], [true, false]);
});

test('says which site a login is for when it is asked for elsewhere', () => {
  assert.deepEqual(choose([login('bank', ['www.bank.example/x'])], PAGE, 'bank'), {
    is: 'not secure',
    site: 'bank.example',
  });
});
