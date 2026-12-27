// Which calls of a script count as clicks and keys, and that everything else is given as Playwright gives it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Hands } from '../../../src/program/scripts/own.ts';
import type { Script } from '../../../src/program/scripts/script.ts';
import { watched } from '../../../src/program/scripts/watched.ts';

const connection = {};
class Part {
  readonly _connection = connection;
  readonly _type: string;
  readonly _page: Part | undefined;
  constructor(type: string, page?: Part) {
    this._type = type;
    this._page = page;
  }
  mainFrame(): Part {
    return this;
  }
}

/** What was noted of one call: an action, a reading, or that the page is left. */
async function notes(kind: string, name: string, gives?: unknown, ...given: unknown[]): Promise<string> {
  const noted: string[] = [];
  const hands = {
    act: async (_: Script, __: unknown, run: () => Promise<unknown>, does: string) => (noted.push(does), run()),
    runs: async (_: Script, __: unknown, run: () => Promise<unknown>) => (noted.push('runs'), run()),
    hasRead: () => noted.push('reads'),
    leaves: () => () => noted.push('leaves'),
    learn: async () => {},
  } as unknown as Hands;
  const page = new Part('Page');
  const real = kind === 'Page' ? page : new Part(kind, page);
  await watched({} as Script, hands, { real, name, given }, async () => gives);
  return noted.join(' ');
}

test('an action is one by whatever name, and so is code that acts', async () => {
  for (const name of ['blur', 'focus', 'click', 'scrollIntoViewIfNeeded', 'selectText'])
    assert.equal(await notes('Locator', name), 'acts', name);
  assert.equal(await notes('Keyboard', 'press'), 'types');
  assert.equal(await notes('Page', 'goto'), 'leaves');
  for (const name of ['locator', 'waitForTimeout', 'setViewportSize'])
    assert.equal(await notes('Page', name), '', name);
  assert.equal(await notes('Page', '$eval', undefined, 'input', 'el => el.blur()'), 'acts');
  assert.equal(await notes('Page', 'evaluate', 'x', (a: HTMLElement) => a.focus()), 'acts reads');
  assert.equal(await notes('Page', 'evaluate', undefined, 'const blurred = 1'), 'runs');
});

test('whatever brings something out of the page has read it, and nothing else', async () => {
  for (const name of ['screenshot', 'innerText', 'getAttribute', 'count', 'isVisible', 'pdf', 'title'])
    assert.equal(await notes('Page', name, 'something'), 'reads', name);
  for (const nothing of [0, '', false, null]) assert.equal(await notes('Page', 'evaluate', nothing), 'runs reads');
  assert.equal(await notes('Page', 'evaluate', undefined), 'runs');
  assert.equal(await notes('Page', 'evaluateHandle', new Part('JSHandle')), 'runs');
  assert.equal(await notes('JSHandle', 'jsonValue', 1), 'reads');
  assert.equal(await notes('Request', 'url', 'x'), '');
});

test('the same call at the same place is the same reading, and nothing else is', async () => {
  const page = new Part('Page');
  const handle = () => new Part('ElementHandle', page);
  const locator = (selector: string) => Object.assign(new Part('Frame', page), { _selector: selector });
  const whats: string[] = [];
  const hands = {
    runs: (_: Script, __: unknown, run: () => Promise<unknown>) => run(),
    hasRead: (_: Script, __: unknown, what: string) => whats.push(what),
    learn: async () => {},
  } as unknown as Hands;
  const reads = async (real: object, name: string, given: unknown[] = [], gives: unknown = 'text') => {
    await watched({} as Script, hands, { real, name, given }, async () => gives);
    return whats.at(-1);
  };
  const same = async (one: () => Promise<unknown>, other: () => Promise<unknown>) => (await one()) === (await other());
  const code = (n: number) => () => reads(page, 'evaluate', [(x: number) => document.title + x, n]);
  assert.ok(await same(code(1), code(1)));
  assert.ok(!(await same(code(1), code(2))));
  const text = (selector: string) => () => reads(locator(selector), 'innerText');
  assert.ok(await same(text('#rows'), text('#rows')), 'a locator is made anew each time');
  assert.ok(!(await same(text('#rows'), text('h1'))));
  assert.ok(!(await same(text('#rows'), () => reads(locator('#rows'), 'innerHTML'))));
  const through =
    (selector: string, at = 0) =>
    async () => {
      const all = [handle(), handle()];
      await reads(page, '$$', [selector], all);
      return reads(all[at] ?? assert.fail(), 'innerText');
    };
  assert.ok(await same(through('#rows'), through('#rows')), 'and so is a handle');
  assert.ok(!(await same(through('#rows'), through('h1'))));
  assert.ok(!(await same(through('#rows'), through('#rows', 1))));
});

test('what needs the keyboard is told apart from other actions', async () => {
  for (const name of ['press', 'pressSequentially', 'fill', 'clear'])
    assert.equal(await notes('Locator', name), 'types', name);
  for (const name of ['down', 'up', 'insertText']) assert.equal(await notes('Keyboard', name), 'types', name);
  assert.equal(await notes('Mouse', 'down'), 'acts');
  assert.equal(await notes('Locator', 'click', undefined, { modifiers: ['Shift'] }), 'types');
});

test('type() of a field is typing, and type() of a question says at once what it is', async () => {
  const acted: string[] = [];
  const hands = {
    act: async (_: Script, __: unknown, run: () => Promise<unknown>) => {
      acted.push('typing');
      return run();
    },
  } as unknown as Hands;
  const page = new Part('Page');
  const call = (real: object) => watched({} as Script, hands, { real, name: 'type', given: ['text'] }, () => 'prompt');
  for (const kind of ['Dialog', 'ConsoleMessage']) assert.equal(call(new Part(kind, page)), 'prompt');
  assert.deepEqual(acted, []);
  assert.equal(await call(page), 'prompt');
  assert.deepEqual(acted, ['typing']);
});

test('what can come out of a field is given only once it is known what passwords stand there', async () => {
  const given: string[] = [];
  const stop = new AbortController();
  const END = new Error('The script has ended.');
  const call = (kind: string, name: string, learn: () => Promise<void>, run: () => Promise<unknown>) => {
    const script = { typed: new Set<string>(), stopped: stop.signal, isOfEnd: (error: unknown) => error === END };
    const runs = (_: unknown, __: unknown, act: () => unknown) => act();
    const hands = { learn, hasRead: () => {}, act: runs, runs };
    const page = new Part('Page');
    const real = kind === 'Page' ? page : new Part(kind, page);
    const code = [(text: string) => text, { password: 'given to it' }];
    const made = watched(script as Script, hands as unknown as Hands, { real, name, given: code }, run);
    return { script, made: made as Promise<unknown> };
  };
  for (const [kind, name] of [
    ['Page', 'evaluate'],
    ['Page', '$eval'],
    ['Page', 'content'],
    ['Page', 'addScriptTag'],
    ['Locator', 'evaluateAll'],
    ['Locator', 'inputValue'],
    ['JSHandle', 'jsonValue'],
  ] as const) {
    const learned = Promise.withResolvers<void>();
    const gives = call(
      kind,
      name,
      () => learned.promise,
      async () => name,
    ).made.then((text) => given.push(String(text)));
    await new Promise((next) => setImmediate(next));
    assert.deepEqual(given, [], name);
    learned.resolve();
    await gives;
    assert.deepEqual(given.splice(0), [name]);
  }

  const silent = async (): Promise<void> => {
    throw new Error('The page did not answer');
  };
  const held = call('Page', 'evaluate', silent, async () => 'what it gave');
  await assert.rejects(held.made, /did not answer/);
  assert.deepEqual([...held.script.typed], ['given to it'], 'it can stand in the line that is quoted');
  const failed = call('Page', 'evaluate', silent, () => Promise.reject(new Error('what is in the field')));
  await assert.rejects(failed.made, /did not answer/);
  const said =
    'strict mode violation:\n    1) <input type="password" id="x" value="a "b" > c"/> aka #x\n    2) <b>next</b>';
  const looked = call('Locator', 'innerText', silent, () => Promise.reject(new Error(said)));
  await assert.rejects(looked.made, ({ message, stack }: Error) => {
    assert.equal(message, said.replace(/"a "b".*/, '(held back: the page did not answer)'));
    return !stack?.includes('"b"');
  });
  let learned = 0;
  const clicked = call(
    'Locator',
    'click',
    async () => void (learned += 1),
    () => Promise.reject(new Error('<input value="x">')),
  );
  await assert.rejects(clicked.made, /<input/);
  assert.equal(learned, 1, 'an error of any call can say what the field looks like');
  // Nothing of a field is in these, and a click in a page that is busy then is done.
  assert.equal(await call('Page', 'title', silent, async () => 'title').made, 'title');
  assert.equal(await call('Page', 'click', silent, async () => 'clicked').made, 'clicked');

  const never = (): Promise<never> => assert.fail('nobody waits for this');
  const refused = (): Promise<never> => Promise.reject(new Error('The script was stopped.'));
  await assert.rejects(call('Route', 'abort', never, refused).made, /was stopped/);
  await assert.rejects(call('Page', 'click', never, () => Promise.reject(END)).made, /has ended/);
  stop.abort();
  await assert.rejects(call('Page', 'click', never, refused).made, /was stopped/);
  await call('Page', 'evaluate', silent, async () => 'what nobody hears').made;
});
