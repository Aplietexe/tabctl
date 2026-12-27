// Names and passwords that go to a server, and what an error about such a request says of them.
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { request } from 'playwright-core';
import type { JsonObject } from '../../../src/shared/channel.ts';
import { credentialsIn } from '../../../src/program/relay/credentials.ts';
import { changeRequests } from '../../../src/program/relay/inside.ts';

const packed = (text: string): string => Buffer.from(text).toString('base64');

test('what stands in an address is known as it is typed and as the server gets it', () => {
  for (const [url, found] of [
    ['https://ada:pw@a.example/', ['pw', packed('ada:pw')]],
    // The browser reads the encoded letters before it packs both.
    ['https://alice%40uni.edu:p%20w@a.example/', ['p w', packed('alice@uni.edu:p w')]],
    ['https://%C3%A9va:100%@a.example/', ['100%', packed('éva:100%')]],
    // A key is often given as the name.
    ['https://ghp_abc@a.example/', [packed('ghp_abc:')]],
    ['https://a.example/', []],
  ] as const) {
    assert.deepEqual(credentialsIn('Page.navigate', { url }), found);
    assert.deepEqual(credentialsIn('fetch', { url }), found, 'and by a request of no tab');
  }
});

test('so is what goes along in a header, whichever way a script adds it', () => {
  const list = [
    { name: 'Accept', value: '*/*' },
    { name: 'Authorization', value: `Basic ${packed('ada:pw')}` },
  ];
  const ways: readonly [string, JsonObject][] = [
    ['Network.setExtraHTTPHeaders', { headers: { authorization: `Basic ${packed('ada:pw')}` } }],
    ['Fetch.continueRequest', { requestId: 'x', headers: list }],
    ['fetch', { url: 'https://a.example/', headers: list }],
  ];
  for (const [method, params] of ways)
    assert.deepEqual(credentialsIn(method, params), [packed('ada:pw'), 'pw'], method);
  assert.deepEqual(credentialsIn('Network.setExtraHTTPHeaders', { headers: { authorization: 'Bearer key' } }), ['key']);
});

test('the error of a request that failed has none of its headers: the cookies of the person are in there', async () => {
  const server = http.createServer((asked, res) => {
    if (asked.url === '/gone') return void asked.socket.destroy();
    res.writeHead(302, { location: '/gone', 'set-cookie': 'new=COOKIE-2' }).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const at = server.address();
  const url = `http://127.0.0.1:${typeof at === 'object' && at ? at.port : 0}/go`;
  const cookie = { name: 'session', value: 'COOKIE-1', domain: '127.0.0.1', path: '/', expires: -1 };
  const kept = { ...cookie, httpOnly: false, secure: false, sameSite: 'Lax' } as const;
  const context = await request.newContext({ storageState: { cookies: [kept], origins: [] } });
  const sent: JsonObject[] = [];
  changeRequests(
    context,
    () => undefined,
    (params) => sent.push(params),
  );
  try {
    const failed = context.get(url, { headers: { authorization: 'Bearer KEY' } });
    await assert.rejects(failed, (error: Error) => {
      const all = [error.message, error.stack, JSON.stringify(error)].join('\n');
      assert.doesNotMatch(all, /COOKIE|KEY|user-agent/);
      assert.match(error.message, /ECONNRESET|socket hang up/);
      assert.match(error.message, /→ GET http.*\/go[\s\S]*← 302 Found[\s\S]*→ GET http.*\/gone/, 'where it went stays');
      return true;
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.['url'], url);
  } finally {
    await context.dispose();
    server.close();
  }
});
