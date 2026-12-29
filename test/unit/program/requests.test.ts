// Which requests of a page an agent hears of as not finished.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock, test } from 'node:test';
import type { Page, Request } from 'playwright-core';
import { Requests } from '../../../src/program/pages.ts';

const SECOND = 1_000;

function setUp() {
  mock.timers.reset();
  mock.timers.enable({ apis: ['Date'] });
  const documents = new EventEmitter();
  const page = Object.assign(new EventEmitter(), { mainFrame: () => ({ _eventEmitter: documents }) });
  const times = new Map<Request, number>();
  const requests = new Requests((request) => times.get(request)!);
  requests.watch(page as unknown as Page);
  const sends = (url: string, method = 'POST'): Request => {
    const request = { url: () => url, method: () => method, resourceType: () => 'fetch' } as unknown as Request;
    times.set(request, Date.now());
    page.emit('request', request);
    return request;
  };
  const ends = (request: Request): void => {
    page.emit('response', { request: () => request, headers: () => ({}) });
    page.emit('requestfinished', request);
  };
  /** The server begins to answer. */
  const answers = (request: Request, headers: object = {}) =>
    void page.emit('response', { request: () => request, headers: () => headers });
  /** The browser notes the start a moment later. */
  const came = (url: string, began = Date.now()) => requests.came(page as unknown as Page, 'POST', url, began + 2);
  const unfinished = () => requests.unfinished(page as unknown as Page);
  const waiting = (): number => unfinished().waiting.length;
  const loading = () => requests.loading(page as unknown as Page);
  const waitedFor = () => requests.waitedFor(page as unknown as Page);
  return { documents, sends, ends, waiting, answers, came, unfinished, loading, waitedFor };
}
const ALL = 'https://a.example/graphql';

void test('a missing end cannot keep a page loading or renew a warning on every timeout', () => {
  const { sends, loading, waitedFor, unfinished } = setUp();
  sends(ALL);
  mock.timers.tick(20 * SECOND);
  const lost = sends(ALL);
  mock.timers.tick(10 * SECOND);
  waitedFor();
  assert.deepEqual(unfinished().waiting, [lost], 'the agent hears what it waited for');
  mock.timers.tick(10 * SECOND);
  assert.equal(loading(), false);
  const next = sends(ALL);
  assert.equal(loading(), true);
  mock.timers.tick(10 * SECOND);
  waitedFor();
  assert.deepEqual(unfinished().waiting, [next]);
});

void test('what a page asks for again and again is not waited for once its server took longer than anybody waits', () => {
  const { documents, sends, ends, waiting } = setUp();
  const first = sends(ALL);
  assert.equal(waiting(), 1);
  mock.timers.tick(25 * SECOND);
  ends(first);
  sends(ALL);
  assert.equal(waiting(), 0);
  documents.emit('navigated', { newDocument: {} });
  sends(ALL);
  assert.equal(waiting(), 1, 'another page');
});

void test('one slow answer does not hide what the page asks for at the same address later', () => {
  const { sends, ends, waiting } = setUp();
  const slow = sends(ALL);
  mock.timers.tick(25 * SECOND);
  ends(slow);
  const quick = sends(ALL);
  mock.timers.tick(SECOND);
  ends(quick);
  sends(ALL);
  assert.equal(waiting(), 1);
});

void test('an answer of which the browser says that all came is finished, whether the page has read it or not', () => {
  const { sends, answers, came, unfinished } = setUp();
  // The browser and the debugger tell in any order.
  const first = sends(ALL);
  answers(first);
  assert.deepEqual(unfinished().coming, [first]);
  came(`${ALL}?other`);
  assert.deepEqual(unfinished().coming, [first], 'that was something else');
  came(ALL);
  assert.deepEqual(unfinished().coming, []);
  mock.timers.tick(2 * SECOND);
  const second = sends(ALL);
  answers(second);
  assert.deepEqual(unfinished().coming, [second], 'one end is that of one request');
  came(ALL);
  assert.deepEqual(unfinished(), { waiting: [], coming: [] });
});

void test('of two answers from one address at once none is finished before both are', () => {
  const { sends, answers, came, unfinished } = setUp();
  const both = [sends(ALL), sends(ALL)];
  for (const one of both) answers(one);
  came(ALL);
  assert.deepEqual(unfinished().coming, both, 'nobody says which one it was');
  came(ALL);
  assert.deepEqual(unfinished().coming, []);
  mock.timers.tick(2 * SECOND);
  const next = sends(ALL);
  answers(next);
  assert.deepEqual(unfinished().coming, [next]);
});

void test('the end of what a worker asked for there is not that of an answer to the page', () => {
  const { sends, answers, came, unfinished } = setUp();
  came(ALL);
  mock.timers.tick(SECOND);
  const own = sends(ALL);
  answers(own);
  assert.deepEqual(unfinished().coming, [own]);
  came(ALL, Date.now() - SECOND);
  assert.deepEqual(unfinished().coming, [own], 'also when it is told of later');
});

void test('what has no end keeps nothing waiting that went to the same address', () => {
  const { sends, answers, came, unfinished } = setUp();
  answers(sends(ALL), { 'content-type': 'text/event-stream' });
  mock.timers.tick(100);
  const own = sends(ALL);
  answers(own);
  came(ALL);
  assert.deepEqual(unfinished().coming, []);
});
