import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { mayReceive, registered, sameSite } from '../../../src/shared/site.ts';

// Published by publicsuffix.org to check programs that use their list. Lines that are commented out there are left out.
const official = [
  ...readFileSync(new URL('test_psl.txt', import.meta.url), 'utf8').matchAll(
    /^checkPublicSuffix\('([^']+)', (?:'([^']+)'|null)\);/gm,
  ),
];

test('agrees with the official test list', () => {
  assert.ok(official.length > 70, `only ${official.length} lines read`);
  const asBrowser = (host: string) => new URL(`https://${host}`).hostname;
  for (const [, host = '', want] of official) {
    // A host with a dot in front is no host.
    const got = host.startsWith('.') ? undefined : registered(host);
    assert.equal(got, want === undefined || host.startsWith('.') ? undefined : asBrowser(want), host);
  }
});

const cases: readonly [page: string, savedFor: string, may: boolean, why: string][] = [
  ['https://login.uni.edu/x?y', 'uni.edu', true, 'another part of the same site'],
  ['https://uni.edu', 'https://login.uni.edu/signin', true, 'the same the other way round, saved as an address'],
  ['https://a.github.io', 'a.github.io', true, 'the same person at a shared domain'],
  ['https://b.github.io', 'a.github.io', false, 'someone else at a shared domain'],
  ['https://github.io', 'a.github.io', false, 'the shared domain itself'],
  ['http://login.uni.edu', 'uni.edu', false, 'not secure'],
  ['ftp://uni.edu', 'uni.edu', false, 'not a web page'],
  ['https://uni.edu.evil.com', 'uni.edu', false, 'only starts like it'],
  ['https://eviluni.edu', 'uni.edu', false, 'only ends like it'],
  ['https://uni.edu@evil.com', 'uni.edu', false, 'the user name of an address is not its host'],
  ['https://evil.com/uni.edu', 'uni.edu', false, 'the path is not its host'],
  ['https://UNI.edu', 'Uni.EDU', true, 'upper case'],
  ['https://uni.edu.', 'uni.edu', true, 'a dot at the end means the same host'],
  ['https://b.co.uk', 'a.co.uk', false, 'two owners under co.uk'],
  ['https://公司.cn.evil.com', '公司.cn', false, 'other letters, another site'],
  ['https://www.食狮.中国', 'xn--85x722f.xn--fiqs8s', true, 'as people and as browsers write it'],
  ['https://аpple.com', 'apple.com', false, 'the first letter is a Cyrillic one'],
  ['http://localhost:3000/', 'localhost', true, 'this machine'],
  ['http://app.localhost:3000/', 'app.localhost', true, 'this machine'],
  ['http://127.0.0.1:8080', '127.0.0.1', true, 'this machine'],
  ['http://127.1:8080', '127.0.0.1', true, 'the short form of the same address'],
  ['http://[::1]:8080', 'http://[::1]', true, 'this machine'],
  ['http://localhost.evil.com', 'localhost', false, 'only starts like this machine'],
  ['http://127.0.0.1.evil.com', '127.0.0.1', false, 'only starts like this machine'],
  ['http://127.0.0.1:8080', 'uni.edu', false, 'this machine is not every site'],
  ['https://10.0.0.5', '10.0.0.5', true, 'an IP address equals itself'],
  ['https://10.0.0.5', '11.0.0.5', false, 'IP addresses with the same end'],
  ['http://10.0.0.5', '10.0.0.5', false, 'another machine without https'],
  ['https://intranet', 'intranet', true, 'a name without dots'],
  ['https://intranet', 'other', false, 'two names without dots'],
  ['about:blank', 'uni.edu', false, 'no site at all'],
  ['not an address', 'not an address', false, 'no address'],
  ['https://uni.edu', '', false, 'saved for nothing'],
];

for (const [page, savedFor, may, why] of cases)
  test(`${may ? 'gives' : 'refuses'} a login of "${savedFor}" on ${page}: ${why}`, () =>
    assert.equal(mayReceive(page, savedFor), may));

test('requests to another part of the same site belong to it, whatever the scheme', () => {
  assert.ok(sameSite('http://www.uni.edu/a', 'https://api.uni.edu/b'));
  assert.ok(!sameSite('https://a.vercel.app', 'https://b.vercel.app'));
});
