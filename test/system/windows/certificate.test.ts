// Sites that ask for one of the person's certificates. Linux only: elsewhere the browser takes them from the system, and a
// check has no business there.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { type AddressInfo, connect, createServer as createLine } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { Page } from 'playwright-core';
import { until } from '../../harness/outside.ts';
import { LIMIT, windowsWorld } from './start.ts';

const LINUX = {
  ...LIMIT,
  skip: process.platform !== 'linux' && 'Only the browsers of Linux get the certificate from here.',
};

// The browser looks for the person's certificates in the home folder, so it gets one of its own.
const home = mkdtempSync(path.join(tmpdir(), 'tabctl-home-'));
const at = (name: string): string => path.join(home, name);
if (!LINUX.skip) {
  makeCertificates();
  process.env['HOME'] = home;
  delete process.env['XDG_DATA_HOME'];
}

const here = windowsWorld();
/** What each server got. The browser's window opens before anything is sent. */
const got: string[] = [];
const servers: Server[] = [];
const addressOf = (server: Pick<Server, 'address'>): string =>
  `https://site.test:${(server.address() as AddressInfo).port}`;
/** `slow`: so many ms until it answers. */
async function serve(asks: boolean, slow = 0): Promise<string> {
  const server = createServer(
    {
      key: readFileSync(at('server.key')),
      cert: readFileSync(at('server.crt')),
      ca: readFileSync(at('ca.crt')),
      requestCert: asks,
      rejectUnauthorized: false,
    },
    ({ url }, response) => {
      got.push(String(url));
      // With an icon of its own, so that only we would ask for /favicon.ico.
      const page = '<link rel="icon" href="data:,"><h1>secure</h1>';
      setTimeout(() => response.setHeader('content-type', 'text/html').end(page), slow);
    },
  );
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  return addressOf(server);
}
let asks = '';
before(async () => {
  if (!LINUX.skip) asks = await serve(true);
});
after(() => {
  for (const server of servers) {
    server.close();
    server.closeAllConnections();
  }
});

/** The test's own authority, a server and a person that it vouches for, and the store of the person's browser. */
function makeCertificates(): void {
  const run = (command: string, ...args: string[]): void =>
    void execFileSync(command, args, { cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
  const key = ['-newkey', 'rsa:2048', '-nodes'];
  run('openssl', 'req', '-x509', ...key, '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-subj', '/CN=Test CA');
  for (const [name, about] of [
    ['server', 'subjectAltName=DNS:site.test'],
    ['person', 'extendedKeyUsage=clientAuth'],
  ] as const) {
    writeFileSync(at('about'), about);
    run('openssl', 'req', ...key, '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${name}`);
    const by = ['-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '2', '-extfile', 'about'];
    run('openssl', 'x509', '-req', '-in', `${name}.csr`, ...by, '-out', `${name}.crt`);
  }
  const both = ['-in', 'person.crt', '-inkey', 'person.key', '-passout', 'pass:x'];
  run('openssl', 'pkcs12', '-export', ...both, '-out', 'person.p12', '-name', 'person');
  const store = ['-d', `sql:${at('.pki/nssdb')}`];
  mkdirSync(at('.pki/nssdb'), { recursive: true });
  writeFileSync(at('empty'), '');
  run('certutil', ...store, '-N', '--empty-password');
  run('certutil', ...store, '-A', '-t', 'C,,', '-n', 'Test CA', '-i', 'ca.crt', '-f', 'empty');
  run('pk12util', ...store, '-i', 'person.p12', '-W', 'x', '-k', 'empty');
}

/**
 * The windows on the screen, and the title of the one with the focus. It fails when one of them goes away meanwhile, so it
 * has to be asked again.
 */
function look(): { windows: number; front: string } {
  const env = { ...process.env, ...here.agent.test.display.env };
  const xdotool = (...args: string[]): string => execFileSync('xdotool', args, { env, encoding: 'utf8' }).trim();
  return {
    windows: xdotool('search', '--onlyvisible', '--name', '.').split('\n').length,
    front: xdotool('getactivewindow', 'getwindowname'),
  };
}
/** Not before the person's window, the first one, is in front: that of the agents has it for a moment when it opens. */
const screen = (): Promise<ReturnType<typeof look>> =>
  until('the person has the front', async () => {
    const isIn = await here.inExtension('chrome.windows.getAll().then(([{ focused }]) => focused)');
    const now = look();
    return isIn === true && !now.front.startsWith("Agents' window") && now;
  });

async function told(page: Page, start: ReturnType<typeof look>): Promise<void> {
  const [fact] = await here.fact(page, 'only a person');
  assert.deepEqual({ asks: fact!.asks, waits: fact!.waits }, { asks: 'certificate', waits: undefined });
  assert.equal(here.factsOf(here.tabOf(page)).length, 1);
  assert.deepEqual(got, [], 'the server heard of nobody');
  await until('nothing is open and the person has the front', () => {
    assert.deepEqual(look(), start);
    return true;
  });
}

/** Agents think for longer than a moment between two steps. No window comes to the front at the next one either. */
async function later(step: () => Promise<unknown>): Promise<void> {
  await new Promise((over) => setTimeout(over, 2_000));
  await step();
  // it would come 20 ms later
  await new Promise((over) => setTimeout(over, 200));
  await screen();
}
const closes = (page: Page): Promise<void> => later(() => page.close());

const plain = (page: Page): Promise<unknown> => page.goto(here.site.url('form.html?page=after'));

test('a page: it does not load, and the tab goes on', LINUX, async () => {
  const page = await here.agent.open(here.site.url('form.html?page=before'));
  const start = await screen();
  await assert.rejects(page.goto(`${asks}/page`), /net::ERR_ABORTED/);
  await told(page, start);
  assert.equal(page.url(), here.site.url('form.html?page=before'), 'where it was');
  await later(() => page.goto(here.site.url('form.html?page=another').replace('site.test', 'localhost')));
  // A frame can load just before the person switches to the agents' window.
  await later(async () => {
    await page.setContent('<iframe src="form.html"></iframe>');
    const visit = (who: 'person' | 'agents') =>
      here.inExtension(
        `chrome.windows.getAll().then(([person, agents]) => chrome.windows.update(${who}.id, { focused: true }))`,
      );
    await visit('agents');
    await new Promise((over) => setTimeout(over, 200));
    assert.match(look().front, /^Agents' window/);
    await visit('person');
  });
  await closes(page);
});

test('a window that a page opens', LINUX, async () => {
  const page = await here.agent.open(here.site.url('form.html?page=opens'));
  const start = await screen();
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate((url) => void window.open(url), `${asks}/window`),
  ]);
  await told(popup, start);
  await plain(popup);
  await closes(popup);
  await closes(page);
});

test('a frame, and what a page loads by itself', LINUX, async () => {
  const page = await here.agent.open(here.site.url('form.html?page=frames'));
  const start = await screen();
  // A page that is busy ends its loads later than the browser ends the frame. The images then went out without a certificate,
  // and the browser did not ask the person for this server again.
  await page.evaluate((src) => {
    const work = (): void => {
      for (const end = performance.now() + 20; performance.now() < end;);
      setTimeout(work, 4);
    };
    work();
    for (const kind of ['iframe', 'img', 'img'] as const)
      document.body.append(Object.assign(document.createElement(kind), { src }));
  }, `${asks}/frame`);
  await told(page, start);
  await closes(page);
  const other = await here.agent.open(here.site.url('form.html?page=fetches'));
  const end = other.evaluate((url) => fetch(url).catch(String), `${asks}/data`);
  await told(other, start);
  assert.equal(await end, 'TypeError: Failed to fetch');
  await closes(other);
});

test('a server that is slow, and one that takes long to be reached, are left alone', LINUX, async () => {
  got.length = 0;
  const slow = await serve(false, 2_500);
  const page = await here.agent.open(here.site.url('form.html?page=slow'));
  assert.equal((await page.goto(`${slow}/slow`))?.status(), 200);
  assert.deepEqual(got, ['/slow'], 'no request of ours');
  // The same server at the end of a line on which nothing arrives for a while. We look, and it asks for nothing.
  const line = createLine((from) => {
    const to = connect(Number(new URL(slow).port), '127.0.0.1');
    setTimeout(() => from.pipe(to).pipe(from), 2_500);
    for (const end of [from, to]) end.on('error', () => {});
  });
  await new Promise<void>((done) => line.listen(0, '127.0.0.1', done));
  assert.equal((await page.goto(`${addressOf(line)}/far`))?.status(), 200);
  line.close();
  assert.deepEqual(here.factsOf(here.tabOf(page)), []);
  await page.close();
});
