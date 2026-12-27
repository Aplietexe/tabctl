// One program after the other in the same browser: what the next one knows, and what it says of the rest.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { TestContext } from 'node:test';
import { Handover } from '../../../src/program/update/handover.ts';
import { Numbers } from '../../../src/program/relay/numbers.ts';
import { NoteOnDisk } from '../../../src/program/update/note.ts';
import { Shelf } from '../../../src/program/scripts/shelf.ts';
import { announce } from '../../../src/shared/reach.ts';
import { Secrets } from '../../../src/shared/secrets.ts';
import type { ProfileId, TabId } from '../../../src/shared/names.ts';
import { serve } from '../../../src/program/server.ts';

const home = mkdtempSync(path.join(tmpdir(), 'tabctl-handover-'));
process.env['TABCTL_HOME'] = home;
after(() => rmSync(home, { recursive: true, force: true }));

const PASSWORD = 'correct horse battery';
const MARKED = 'sk-marked-secret';
const [plain, typed, unused] = [1 as TabId, 2 as TabId, 3 as TabId] as const;

let profiles = 0;
/** A browser with these tabs, and the programs that it starts one after the other. */
function browser(t: TestContext) {
  const profile = `p${++profiles}` as ProfileId;
  const open = new Set([plain, typed, unused]);
  const listened = new Set<TabId>();
  const start = async (isSame?: boolean) => {
    const guarded: TabId[] = [];
    const shelf = new Shelf();
    const numbers = new Numbers();
    const note = new NoteOnDisk(profile);
    const secrets: Secrets = new Secrets(() => void handover.remember());
    const around = {
      profile,
      secrets,
      shelf,
      listens: (tab: TabId) => listened.has(tab),
      isOpen: (tab: TabId) => isSame !== false && open.has(tab),
      isSame,
      guard: (tab: TabId) => guarded.push(tab),
      numbers,
      failed: (error: unknown) => assert.fail(String(error)),
    };
    const handover: Handover = new Handover(around, note, await note.read());
    const storeOf = (tab: TabId) => shelf.all().find(({ tabs }) => tabs.includes(tab))?.store;
    return { handover, shelf, secrets, guarded, numbers, storeOf };
  };
  /** The first program ends for an update, with a password in one tab and something marked. */
  const ends = async () => {
    const first = await start();
    first.shelf.put([typed], {});
    first.secrets.typed(PASSWORD, typed);
    first.secrets.mark(MARKED);
    await first.handover.promises();
    await first.handover.leaves('first');
  };
  /** The next program announces itself, and gets what the keeper brings. */
  const arrives = async (next: Awaited<ReturnType<typeof start>>, key: string) => {
    const server = await serve(
      key,
      '1.0.0',
      async (ask) => ({ ok: ask.ask === 'inherit' && next.handover.takes(ask.secrets), parts: [] }),
      assert.fail,
    );
    t.after(() => server.close());
    await announce({ pid: 1, began: 1, port: server.port, key, browser: 'chrome', profile, version: '1.0.0' });
  };
  const onDisk = () => readFileSync(path.join(home, 'tabs', `${profile}.update`), 'utf8');
  return { start, ends, open, listened, arrives, onDisk };
}

test('two updates in a row: all of it is there, and each loss is told once to the first script that uses the tab', async (t) => {
  const { start, listened, arrives, onDisk } = browser(t);
  const first = await start();
  await first.handover.ready;
  first.shelf.put([plain], { n: 41 });
  first.shelf.put([typed], { n: 42, typed: PASSWORD });
  first.shelf.put([unused], { does: () => 1 });
  first.secrets.typed(PASSWORD, typed);
  listened.add(plain);
  await first.handover.promises();
  await first.handover.leaves('first');
  assert.ok(!onDisk().includes(PASSWORD));

  const second = await start();
  await arrives(second, 'second');
  await second.handover.ready;
  assert.deepEqual([second.storeOf(plain), second.storeOf(typed)], [{ n: 41 }, { n: 42 }]);
  assert.equal(second.secrets.clean(PASSWORD, []), '(hidden, 21 characters)');
  assert.deepEqual(second.handover.since(plain), { why: 'update', listened: true, forgot: false, store: 'kept' });
  assert.deepEqual(second.handover.since(typed), {
    why: 'update',
    listened: false,
    forgot: false,
    store: { except: ['typed'] },
  });
  assert.equal(second.handover.since(typed), undefined);
  listened.clear();
  await second.handover.promises();
  await second.handover.leaves('second');

  const third = await start();
  await arrives(third, 'third');
  await third.handover.ready;
  assert.deepEqual([third.storeOf(plain), third.storeOf(typed)], [{ n: 41 }, { n: 42 }]);
  assert.equal(third.handover.since(plain), undefined);
  // Nobody has used this one since the first program.
  assert.deepEqual(third.handover.since(unused), {
    why: 'update',
    listened: false,
    forgot: false,
    store: { except: ['does'] },
  });
  assert.deepEqual(third.guarded, []);
});

test('the memory never arrives: what was in it is told, and a tab with a password shows nothing any more', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { start, onDisk } = browser(t);
  const first = await start();
  first.shelf.put([plain], { n: 41 });
  first.shelf.put([typed], { typed: PASSWORD });
  first.secrets.typed(PASSWORD, typed);
  await first.handover.promises();
  assert.ok(!onDisk().includes(PASSWORD));

  const next = await start();
  let isReady = false;
  void next.handover.ready.then(() => (isReady = true));
  t.mock.timers.tick(9_999);
  await new Promise(setImmediate);
  assert.equal(isReady, false);
  t.mock.timers.tick(1);
  await next.handover.ready;
  assert.deepEqual(next.guarded, [typed]);
  assert.deepEqual(next.handover.since(plain), {
    why: 'update',
    listened: false,
    forgot: false,
    store: { lost: ['n'] },
  });
  assert.deepEqual(next.handover.since(typed), {
    why: 'update',
    listened: false,
    forgot: true,
    store: { lost: ['typed'] },
  });
  assert.equal(next.handover.since(unused), undefined);
});

test('the program dies without a word: the same, and nobody waits', async (t) => {
  const { start, listened } = browser(t);
  const first = await start();
  first.shelf.put([plain], { n: 41 });
  first.shelf.put([unused], {});
  listened.add(unused);
  await first.handover.remember();
  first.secrets.typed(PASSWORD, plain);
  await first.handover.remember();

  const next = await start();
  await next.handover.ready;
  assert.deepEqual(next.guarded, [plain]);
  assert.deepEqual(next.handover.since(plain), { why: 'crash', listened: false, forgot: true, store: { lost: ['n'] } });
  assert.deepEqual(next.handover.since(unused), { why: 'crash', listened: true, forgot: false, store: 'empty' });
});

test('an update that was called off, or a browser that was closed, leaves nothing to tell', async (t) => {
  const { start, open } = browser(t);
  const first = await start();
  first.shelf.put([plain], { n: 41 });
  await first.handover.promises();
  await first.handover.staysAfterAll();
  first.shelf.put([plain], { n: 41, more: 1 });
  await first.handover.remember();
  const crashed = await start();
  assert.deepEqual(crashed.handover.since(plain), {
    why: 'crash',
    listened: false,
    forgot: false,
    store: { lost: ['n', 'more'] },
  });

  first.shelf.put([typed], { n: 41 });
  await first.handover.browserEnded();
  const next = await start();
  await next.handover.ready;
  assert.equal(next.handover.since(typed), undefined);
  // A tab that was closed takes with it what was to be told.
  open.delete(plain);
  assert.equal((await start()).handover.since(plain), undefined);
});

test('each program goes on with its references where the last one was, however that ended', async (t) => {
  const { start } = browser(t);
  const first = await start();
  first.numbers.given(17);
  await first.handover.remember();
  const next = await start();
  assert.equal(next.numbers.from, 1000);
  next.numbers.given(1001);
  await next.handover.promises();
  const last = await start();
  assert.equal(last.numbers.from, 2000);
  // The tabs of the next browser are other ones.
  await last.handover.browserEnded();
  assert.equal((await start()).numbers.from, 0);
});

test('a short password that is a name in `store` of another tab is not on disk, and not told', async (t) => {
  const { start, onDisk } = browser(t);
  const first = await start();
  first.secrets.typed('z9k4x', typed);
  first.shelf.put([plain], { z9k4x: 1 });
  await first.handover.promises();
  assert.ok(!onDisk().includes('z9k4x'), onDisk());
  const next = await start();
  assert.ok(!JSON.stringify(next.handover.since(plain)).includes('z9k4x'));
});

test('the only tab is closed while the program is replaced: what must stay hidden is still known', async (t) => {
  const { start, ends, open, arrives } = browser(t);
  await ends();
  open.clear();
  const next = await start(true);
  await arrives(next, 'next');
  await next.handover.ready;
  assert.equal(next.secrets.clean(`${PASSWORD} ${MARKED}`, []), '(hidden, 21 characters) (hidden, 16 characters)');
});

test('another browser follows on an update: it waits for nothing, and gets nothing of the one before', async (t) => {
  const { start, ends, arrives } = browser(t);
  await ends();
  const next = await start(false);
  await next.handover.ready;
  await arrives(next, 'next');
  // The keeper has nothing more to do once it has been heard.
  await new Promise((later) => setTimeout(later, 300));
  assert.equal(next.secrets.clean(`${PASSWORD} ${MARKED}`, []), `${PASSWORD} ${MARKED}`);
});

test('the browser was closed after an update and opened again: it gets nothing from before', async (t) => {
  const { start, arrives } = browser(t);
  const first = await start();
  first.secrets.mark(PASSWORD);
  first.shelf.put([plain], { n: 41 });
  await first.handover.promises();
  await first.handover.leaves('first');
  await first.handover.browserEnded();
  const next = await start();
  await arrives(next, 'next');
  await next.handover.ready;
  // The keeper has nothing more to do once it has been heard.
  await new Promise((later) => setTimeout(later, 300));
  assert.equal(next.secrets.clean(PASSWORD, []), PASSWORD);
  assert.equal(next.storeOf(plain), undefined);
});
