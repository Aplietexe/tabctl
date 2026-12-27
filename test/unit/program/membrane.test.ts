// What a script holds of Playwright's shared objects, with some of our own in their place.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Membrane } from '../../../src/program/scripts/membrane.ts';
import type { Method } from '../../../src/program/scripts/membrane.ts';

const connection = {};
class Page {
  readonly _type = 'Page';
  readonly _connection = connection;
  readonly heard: ((...given: unknown[]) => unknown)[] = [];
  readonly keyboard = new Keyboard(this);
  readonly url = (): string => 'https://a.example/';
  frame(from?: Page): { page: Page } | Page {
    return from ?? this;
  }
  async pages(): Promise<readonly Page[]> {
    return [this];
  }
  evaluate(run: unknown, given: unknown): unknown {
    return [run, given];
  }
  on(_: string, run: (...given: unknown[]) => unknown): this {
    this.heard.push(run);
    return this;
  }
  off(_: string, run: (...given: unknown[]) => unknown): this {
    this.heard.splice(this.heard.indexOf(run), 1);
    return this;
  }
  readonly routes: (readonly unknown[])[] = [];
  route(...given: unknown[]): void {
    this.routes.push(given);
  }
  unroute(...given: unknown[]): boolean {
    return this.routes.some((one) => one.every((part, at) => part === given[at]));
  }
}
class Keyboard {
  readonly page: Page;
  constructor(page: Page) {
    this.page = page;
  }
}

function between(methods: Readonly<Record<string, Method>> = {}) {
  const calls: string[] = [];
  const real = new Page();
  const membrane = new Membrane({
    method: (kind, name) => methods[`${kind}.${name}`],
    call: ({ name }, run) => {
      calls.push(name);
      return run();
    },
    callback: ({ name, event, later }, run) => {
      calls.push(`${name} ${event}${later ? ' later' : ''}`);
      return run();
    },
  });
  return { calls, real, membrane, page: membrane.give(real) as Page };
}

void test('the same thing is the same for the script, and never the shared one', async () => {
  const { real, page, membrane } = between();
  assert.notEqual(page, real);
  assert.equal(membrane.give(real), page);
  assert.equal(page.frame(), page);
  assert.equal(page.keyboard, page.keyboard);
  assert.notEqual(page.keyboard, real.keyboard);
  assert.deepEqual(
    (await page.pages()).map((one) => one === page),
    [true],
  );
});

void test('Playwright gets its own objects back, also from inside of data', () => {
  const { real, page, membrane } = between();
  assert.equal(membrane.take(page), real);
  assert.deepEqual(membrane.take({ has: [page] }), { has: [real] });
  const bytes = Buffer.from('x');
  assert.equal(membrane.take(bytes), bytes);
});

void test('every call passes by, and a method can be another one here', () => {
  const { calls, page } = between({ 'Page.url': () => 'ours' });
  assert.equal(page.url(), 'ours');
  page.frame();
  assert.deepEqual(calls, ['url', 'frame']);
});

void test('a function for the page stays as it is, and one that Playwright calls gets what the script knows', () => {
  const { calls, real, page } = between();
  const run = (): string => 'in the page';
  assert.deepEqual(page.evaluate(run, 1), [run, 1]);
  const got: unknown[] = [];
  const hear = (from: unknown): unknown => got.push(from);
  page.on('popup', hear);
  real.heard[0]?.(real);
  assert.deepEqual(got, [page]);
  assert.ok(calls.includes('on popup later'));
  page.off('popup', hear);
  assert.equal(real.heard.length, 0);
});

void test('data stays data, whatever its fields are called', () => {
  const { membrane } = between();
  const inside = { constructor: 'test', _connection: {}, _type: 'Page' };
  for (const data of [inside, [inside], { constructor: null }, Object.assign(Object.create(null), inside)])
    assert.equal(membrane.give(data), data);
});

void test('a function that is told where it was called gets what the script knows, and data as it is', () => {
  const { real, page, membrane } = between();
  const from = { frame: { name: 'top' }, page: real };
  const given = membrane.give(from) as typeof from;
  assert.equal(given.page, page);
  assert.equal(given.frame, from.frame);
  const data = { frame: 'top' };
  assert.equal(membrane.give(data), data);
});

void test('unroute() finds what route() was given, a handler and a function for the address, also when it came first', () => {
  const { calls, page } = between();
  const [handle, fits] = [(): string => 'handled', (): boolean => true];
  assert.equal(page.unroute(fits, handle), false);
  page.route(fits, handle);
  page.route('**/data', handle);
  assert.equal(page.unroute(fits, handle), true);
  assert.equal(page.unroute('**/data', handle), true);
  calls.length = 0;
  for (const one of page.routes[0] ?? []) (one as () => unknown)();
  assert.deepEqual(calls, ['route ', 'route  later'], 'whether the address fits is asked at once');
});
