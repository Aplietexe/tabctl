// What a script sets up in its tabs, and what is left of that afterwards.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { describe, test } from 'node:test';
import type { Page } from 'playwright-core';
import { Listeners } from '../../../src/program/scripts/listeners.ts';
import type { Script } from '../../../src/program/scripts/script.ts';
import { Setups } from '../../../src/program/scripts/setups.ts';
import type { TabId } from '../../../src/shared/names.ts';

const page = () => new EventEmitter() as unknown as Page & EventEmitter;

void describe('setups', () => {
  void test('for all tabs: also for those that come later, and all of it is taken back, the last first', async () => {
    const setups = new Setups();
    const done: string[] = [];
    const [a, b] = [page(), page()];
    const setUp = (what: string) => async (at: Page) => {
      const where = at === a ? 'a' : 'b';
      done.push(`${what} ${where}`);
      return () => done.push(`no ${what} ${where}`);
    };
    await setups.join(a);
    await setups.everywhere('offline', setUp('offline'));
    await setups.everywhere('headers', setUp('headers'));
    await setups.join(b);
    await setups.join(b);
    assert.deepEqual(done.splice(0), ['offline a', 'headers a', 'offline b', 'headers b']);
    await setups.takeBack();
    assert.deepEqual(
      done.filter((x) => x.endsWith('a')),
      ['no headers a', 'no offline a'],
    );
    assert.deepEqual(
      done.filter((x) => x.endsWith('b')),
      ['no headers b', 'no offline b'],
    );
  });

  void test('one that ends up done after the script is over is taken back at once', async () => {
    const setups = new Setups();
    const done: string[] = [];
    const slow = Promise.withResolvers<void>();
    await setups.join(page());
    const setting = setups.everywhere('route', async () => {
      await slow.promise;
      return () => done.push('undone');
    });
    await setups.takeBack();
    slow.resolve();
    await setting;
    assert.deepEqual(done, ['undone']);
  });

  void test('a tab that is gone needs nothing, and holds up no other', async () => {
    const setups = new Setups();
    const done: string[] = [];
    const [gone, broken, fine] = [page(), page(), page()];
    for (const one of [gone, broken, fine]) await setups.join(one);
    setups.note(gone, 'size', () => done.push('gone'));
    setups.note(broken, 'size', () => Promise.reject(new Error('Target closed')));
    setups.note(fine, 'size', () => done.push('fine'));
    gone.emit('close');
    await setups.takeBack();
    assert.deepEqual(done, ['fine']);
  });

  void test('one alone can be taken back, in all tabs', async () => {
    const setups = new Setups();
    const done: string[] = [];
    await setups.join(page());
    for (const key of ['route', 'other']) await setups.everywhere(key, async () => () => done.push(key));
    await setups.notAnyMore('route');
    assert.deepEqual(done, ['route']);
    await setups.join(page());
    await setups.takeBack();
    assert.deepEqual(done, ['route', 'other', 'other']);
  });
});

void describe('what scripts listen to', () => {
  const [one, two] = [1 as TabId, 2 as TabId];
  function listening() {
    const pages = new Map<object, TabId>();
    const [a, b, context] = [page(), page(), new EventEmitter()];
    pages.set(a, one).set(b, two);
    const heard: string[] = [];
    const said: string[] = [];
    const listeners = new Listeners({
      tabOf: (value) => pages.get(value),
      isOf: (script, tab) => script.tabs.has(tab),
      hearConsole: async (tab, on) => void said.push(`console ${tab} ${on}`),
      listened: (tab, on) => void said.push(`listened ${tab} ${on}`),
    });
    const script = (job: string, ...tabs: TabId[]) => ({ job, tabs: new Set(tabs), over: false }) as unknown as Script;
    return { a, b, context, heard, said, listeners, script };
  }

  void test('through the shared context a script hears only what its own tabs do', () => {
    const { a, b, context, heard, listeners, script } = listening();
    listeners.add(script('x', one), context, 'request', (from) => heard.push(from === a ? 'a' : 'b'), false);
    context.emit('request', a);
    context.emit('request', b);
    context.emit('request', 'nothing of a tab');
    assert.deepEqual(heard, ['a']);
  });

  void test('the console is heard only while somebody listens to it', () => {
    const { a, said, listeners, script } = listening();
    const run = () => {};
    const mine = script('x', one);
    listeners.add(mine, a, 'request', run, false);
    assert.deepEqual(said.splice(0), ['listened 1 true']);
    listeners.add(mine, a, 'console', run, false);
    const stop = listeners.wait(mine, a, 'pageerror');
    assert.deepEqual(said.splice(0), ['console 1 true']);
    listeners.remove(mine, a, 'console', run);
    assert.deepEqual(said.splice(0), []);
    stop();
    listeners.remove(mine, a, 'request', run);
    assert.deepEqual(said, ['console 1 false', 'listened 1 false']);
  });

  void test('a script that has ended takes off its own listeners and no other', () => {
    const { a, heard, listeners, script } = listening();
    const [ended, next] = [script('x', one), script('y', one)];
    Object.assign(ended, { over: true });
    const theirs = () => heard.push('next');
    listeners.add(ended, a, 'request', () => heard.push('ended'), false);
    listeners.add(next, a, 'request', theirs, false);
    listeners.remove(ended, a, 'request', theirs);
    a.emit('request');
    listeners.removeAll(ended, a);
    a.emit('request');
    assert.deepEqual(heard, ['ended', 'next', 'next']);
  });

  void test('once is once, a stopped script hears nothing more, and the next one can take listeners off', () => {
    const { a, heard, listeners, script } = listening();
    const [mine, next] = [script('x', one), script('y', one)];
    listeners.add(mine, a, 'dialog', () => heard.push('once'), true);
    listeners.add(mine, a, 'request', () => heard.push('mine'), false);
    listeners.add(next, a, 'request', () => heard.push('next'), false);
    a.on('request', () => heard.push('the program'));
    for (const event of ['dialog', 'dialog', 'request']) a.emit(event);
    assert.deepEqual(heard.splice(0), ['once', 'mine', 'next', 'the program']);
    listeners.stopped(mine);
    a.emit('request');
    assert.deepEqual(heard.splice(0), ['next', 'the program']);
    listeners.removeAll(script('z', one), a);
    a.emit('request');
    assert.deepEqual(heard, ['the program']);
  });

  void test('of the context, which all share, a script takes off only what is its own', () => {
    const { a, context, heard, listeners, script } = listening();
    const [mine, other] = [script('x', one), script('y', one)];
    listeners.add(mine, context, 'request', () => heard.push('mine'), false);
    listeners.add(other, context, 'request', () => heard.push('other'), false);
    listeners.removeAll(mine, context, 'request');
    context.emit('request', a);
    assert.deepEqual(heard.splice(0), ['other']);
    listeners.removeAll(mine, context);
    context.emit('request', a);
    assert.deepEqual(heard, ['other']);
  });
});
