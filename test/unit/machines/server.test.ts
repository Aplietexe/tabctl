import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { serve } from '../../../src/program/server.ts';
import { newKey, NotReached, talk } from '../../../src/shared/reach.ts';
import type { Running } from '../../../src/shared/reach.ts';
import type { ProfileId } from '../../../src/shared/names.ts';
import type { Answer, Ask, AskRun } from '../../../src/shared/wire.ts';

async function program(t: TestContext, handle: (ask: Ask) => Promise<Answer>) {
  const key = newKey();
  const logged: string[] = [];
  const server = await serve(key, '1.2.0', handle, (what) => logged.push(what));
  t.after(() => server.close());
  const profile = 'p' as ProfileId;
  const running: Running = { pid: 1, began: 0, port: server.port, key, browser: 'chrome', profile, version: '1.2.0' };
  return { running, key, logged, port: server.port };
}

const RUN: AskRun = {
  ask: 'run',
  version: '1.2.0',
  job: 'a1',
  call: 'c',
  code: 'x',
  files: [],
  at: 'mac',
  waitMs: 1,
};
const fine = (): Promise<Answer> => Promise.resolve({ ok: true, parts: [{ text: 'yes' }] });

/** Sends the bytes and gives back everything that came before the other side hung up. */
const raw = (port: number, bytes: string): Promise<string> =>
  new Promise((done) => {
    let got = '';
    const socket = net.connect(port, '127.0.0.1', () => socket.write(bytes));
    socket.on('data', (data) => (got += data.toString()));
    socket.on('error', () => {});
    socket.on('close', () => done(got));
  });

test('whoever does not have the key gets not one byte, and nothing is carried out', async (t) => {
  let asked = 0;
  const { key, port } = await program(t, () => {
    asked += 1;
    return fine();
  });
  const ask = JSON.stringify(RUN);
  const tries = {
    'a page that opens the address': `GET / HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`,
    'a name of its own that leads here': `GET /?${key} HTTP/1.1\r\nHost: evil.example\r\n\r\n`,
    'a form that sends lines of our kind': `POST / HTTP/1.1\r\nHost: evil.example\r\nContent-Type: text/plain\r\n\r\n${key}\n${ask}\n`,
    'a WebSocket': 'GET / HTTP/1.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n',
    'a wrong key': `${'x'.repeat(key.length)}\n${ask}\n`,
    'the start of the key': `${key.slice(0, -1)}\n${ask}\n`,
    'the key and more': `${key}x\n${ask}\n`,
    'an empty line': `\n${ask}\n`,
    'a line without an end': 'x'.repeat(100_000),
  };
  const began = performance.now();
  for (const [who, bytes] of Object.entries(tries)) assert.equal(await raw(port, bytes), '', who);
  // At once, also the line without an end. A page could go on sending for the ten seconds that a key may take.
  assert.ok(performance.now() - began < 5000);
  assert.equal(asked, 0);
});

test('one request, one answer, and many at once', async (t) => {
  const { running } = await program(t, (ask) =>
    Promise.resolve({ ok: true, parts: [{ text: ask.ask === 'run' ? ask.code : '' }] }),
  );
  const long = 'ñ\n'.repeat(500_000);
  const codes = ['a', 'b', long];
  const answers = await Promise.all(codes.map((code) => talk(running, { ...RUN, code })));
  assert.deepEqual(
    answers.map(({ parts }) => parts),
    codes.map((text) => [{ text }]),
  );
});

test('a script for another version does not run, and everything else is understood', async (t) => {
  const asked: string[] = [];
  const { running } = await program(t, (ask) => {
    asked.push(ask.ask);
    return fine();
  });
  const answer = await talk(running, { ...RUN, version: '1.3.0' });
  assert.deepEqual(answer, { ok: false, version: '1.2.0', again: 'updating', parts: [] });
  assert.deepEqual(asked, []);
  assert.equal((await talk(running, { ask: 'list', at: 'mac' })).ok, true);
});

test('a request it does not know gets an answer that says so', async (t) => {
  const { key, port } = await program(t, fine);
  const got = await raw(port, `${key}\n{"ask":"dance"}\n`);
  assert.match(got, /^tabctl\n\{"ok":false.*does not know this request.*dance/);
});

test('an error inside the program is logged, and the asker does not wait for ever', async (t) => {
  const { running, logged } = await program(t, () => Promise.reject(new Error('oh no')));
  await assert.rejects(talk(running, RUN), /ended without an answer/);
  assert.match(logged.join(), /oh no/);
});

test('another program on the port gets the key of old, but not the script', async (t) => {
  let got = '';
  const stranger = net.createServer((socket) => {
    socket.on('data', (data) => {
      got += data.toString();
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    });
  });
  await new Promise<void>((ready) => stranger.listen(0, '127.0.0.1', ready));
  t.after(() => stranger.close());
  const address = stranger.address();
  assert.ok(address && typeof address === 'object');
  const old = { pid: 1, began: 0, port: address.port, key: 'k', browser: 'chrome', version: '1' } as const;
  await assert.rejects(talk({ ...old, profile: 'p' as ProfileId }, RUN), NotReached);
  assert.equal(got, 'k\n');
});
