// What each tab gets when Chrome is busy, the connection breaks or a script stops.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { setImmediate as turn } from 'node:timers/promises';
import { Coming } from '../../../src/program/relay/coming.ts';
import { Input } from '../../../src/program/relay/input.ts';
import { Line } from '../../../src/program/relay/line.ts';

interface Like {
  readonly owner?: 'agents' | 'person';
  readonly isReady?: Promise<unknown>;
  /** The browser cuts the connection before the first command goes out. It is there again after this. */
  readonly isBack?: Promise<unknown>;
  /** The page is busy until then. */
  readonly isFree?: Promise<unknown>;
  readonly firstDrawing?: Promise<void>;
  /** Chrome put the tab to sleep, and the person has not been there since. */
  readonly isAsleep?: () => boolean;
  readonly isRefused?: (what: string) => boolean;
  /** When time passes in the page, each time it is asked. */
  readonly passes?: () => Promise<void>;
}

function browser() {
  const got: string[] = [];
  const sent: string[] = [];
  const ready = new Map<string, Promise<unknown>>();
  const asleep = new Map<string, () => boolean>();
  const channel = {
    ask: async (op: string, { tab, args }: { tab: string; args: string[] }) => {
      if (op === 'ready') await ready.get(tab);
      if (op === 'api') return { width: asleep.get(args[0]!)?.() ? 0 : 800 };
      return {};
    },
  };
  const told: string[] = [];
  const report = ({ on, tab }: { on: string; tab: string }) => told.push(`${tab} ${on}`);
  const input = new Input({ channel, report } as unknown as ConstructorParameters<typeof Input>[0]);
  const tab = (name: string, like: Like = {}) => {
    const { owner = 'agents', isReady = Promise.resolve(), isBack, isFree, firstDrawing } = like;
    ready.set(name, isReady);
    if (like.isAsleep) asleep.set(name, like.isAsleep);
    let isCut = isBack !== undefined;
    let connections = 1;
    const line: Line = {
      tab: name,
      owner,
      firstDrawing,
      hasFramesIn: () => false,
      get connected() {
        return !isCut;
      },
      get connection() {
        return String(connections);
      },
      top: like.passes && { session: null, world: 1 },
      cdp: async (method: string, { type = 'text' }: { type?: string }) => {
        if (method === 'Runtime.evaluate') return like.passes?.();
        if (isCut || like.isRefused?.(type)) throw new Error('Debugger is not attached to the tab.');
        const what = `${name} ${type.replace('mouse', '')}`;
        sent.push(what);
        await isFree;
        got.push(what);
        return {};
      },
      presses: () => {},
      whenConnected: async (run: () => Promise<void>) => {
        await isBack;
        isCut = false;
        return run();
      },
      once: (...given: Parameters<Line['once']>) => Line.prototype.once.apply(line, given),
    } as unknown as Line;
    const mouse = (type: string) => input.send(line, null, 'Input.dispatchMouseEvent', { type, x: 1, y: 1 });
    const click = async (): Promise<void> => {
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await mouse(type);
    };
    const key = (may?: () => Promise<boolean>, key = 'a') =>
      input.send(line, null, 'Input.dispatchKeyEvent', { type: 'keyDown', key }, may);
    const letter = async (): Promise<void> => {
      await key();
      await input.send(line, null, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'a' });
    };
    const isConnected = (is: boolean): void => void ([isCut, connections] = [!is, connections + Number(is)]);
    return { line, mouse, click, key, letter, isConnected, callOff: () => input.callOff(line) };
  };
  return { got, sent, told, input, tab, ready };
}

void test('each tab keeps its order while other tabs type and click', async () => {
  const { got, tab } = browser();
  const [a, b] = [tab('a'), tab('b')];
  await Promise.all([
    a.mouse('mousePressed'),
    b.key(),
    a.mouse('mouseMoved'),
    a.key(),
    a.mouse('mouseReleased'),
    b.click(),
  ]);
  assert.deepEqual(
    got.filter((what) => what.startsWith('a ')),
    ['a Pressed', 'a Moved', 'a keyDown', 'a Released'],
  );
  assert.deepEqual(
    got.filter((what) => what.startsWith('b ')),
    ['b keyDown', 'b Moved', 'b Pressed', 'b Released'],
  );
});

void test('a release goes out behind its press and another tab can type while the page is busy', async () => {
  const { sent, got, tab } = browser();
  const { promise, resolve } = Promise.withResolvers<void>();
  const a = tab('a', { isFree: promise });
  const clicked = Promise.all([a.mouse('mousePressed'), a.mouse('mouseReleased')]);
  await turn();
  assert.deepEqual(sent, ['a Pressed', 'a Released']);
  await tab('b').key();
  assert.deepEqual(got, ['b keyDown']);
  resolve();
  await clicked;
  assert.deepEqual(got, ['b keyDown', 'a Pressed', 'a Released']);
});

for (const what of ['isReady', 'firstDrawing'] as const)
  void test(`a new page that takes long holds up no other tab, and gets all in order then: ${what}`, async () => {
    const { got, tab } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    const slow = tab('slow', { [what]: promise });
    const clicked = Promise.all(['mouseMoved', 'mousePressed', 'mouseReleased'].map(slow.mouse));
    const began = performance.now();
    await tab('b').click();
    assert.ok(performance.now() - began < 500);
    assert.deepEqual(got, ['b Moved', 'b Pressed', 'b Released']);
    resolve();
    await clicked;
    assert.deepEqual(got.slice(3), ['slow Moved', 'slow Pressed', 'slow Released']);
  });

void test('a lost reply after the browser took the key counts as sent and is not repeated', async () => {
  const { tab, got, input } = browser();
  const a = tab('a');
  const send = a.line.cdp.bind(a.line);
  a.line.cdp = async (...args) => {
    const reply = await send(...args);
    if (args[0] !== 'Input.dispatchKeyEvent') return reply;
    a.isConnected(false);
    throw Error('Detached while handling command.');
  };
  await a.key();
  assert.deepEqual([got, input.sent(a.line)], [['a keyDown'], 1]);
});

void test('a page is not asked before each key, but again when something prints', async () => {
  const { sent, input, tab } = browser();
  let asked = 0;
  let isFree = Promise.resolve();
  const a = tab('a', { passes: () => (asked++, isFree) });
  const start = performance.now();
  for (let i = 0; i < 20; i++) await a.letter();
  const took = performance.now() - start;
  // what a page said holds for a tenth of a second
  assert.ok(asked <= 1 + Math.ceil(took / 100), `asked ${asked} times in ${took} ms`);
  const { promise, resolve } = Promise.withResolvers<void>();
  isFree = promise;
  input.prints();
  const before = asked;
  const last = a.letter();
  await turn();
  assert.deepEqual([asked, sent.length], [before + 1, 40]);
  resolve();
  await last;
  assert.equal(sent.length, 42);
});

void test('printing in one tab holds up no input in another', async () => {
  const { got, input, tab } = browser();
  const { promise, resolve } = Promise.withResolvers<void>();
  const a = tab('a', { passes: () => promise });
  input.prints();
  const click = a.mouse('mousePressed');
  await tab('b').key();
  assert.deepEqual(got, ['b keyDown']);
  resolve();
  await click;
  assert.deepEqual(got, ['b keyDown', 'a Pressed']);
});

void test('a key that never arrived is not down, or all that comes next would be taken for a part of it', async () => {
  const coming = new Coming();
  const down = { type: 'keyDown', key: 'a' };
  const fails = coming.run(down, Promise.resolve(), async (step) => {
    step.goes();
    throw Error('lost');
  });
  await assert.rejects(fails);
  assert.equal(await coming.run({ type: 'mouseMoved' }, Promise.resolve(), async (step) => step.isHeld), false);
});

for (const [name, refused, does, order] of [
  ['a release waits for its press', ['mousePressed'], 'click', ['a Pressed', 'a Released']],
  [
    'a release that was refused too waits for its press',
    [...Array<string>(4).fill('mousePressed'), 'mouseReleased'],
    'click',
    ['a Pressed', 'a Released'],
  ],
  [
    'a capital letter waits for its Shift',
    ['rawKeyDown', 'rawKeyDown', 'keyDown'],
    'capital',
    ['a rawKeyDown', 'a keyDown'],
  ],
] as const)
  void test(`what is refused with its connection goes out again before what comes after it: ${name}`, async () => {
    const { got, tab } = browser();
    const left: string[] = [...refused];
    const isRefused = (what: string): boolean => left.includes(what) && left.splice(left.indexOf(what), 1).length > 0;
    const a = tab('a', { isRefused });
    if (does === 'capital') await a.key(undefined, 'A');
    else await Promise.all([a.mouse('mousePressed'), a.mouse('mouseReleased')]);
    assert.deepEqual([got, left], [order, []]);
  });

void test('a key that waited for a new connection still goes to its own tab', async () => {
  const { got, tab } = browser();
  const { promise, resolve } = Promise.withResolvers<void>();
  const key = tab('cut', { isBack: promise }).key();
  const other = tab('b');
  await other.key();
  resolve();
  await key;
  await other.key();
  assert.deepEqual(got, ['b keyDown', 'cut keyDown', 'b keyDown']);
});

// Playwright sends the three commands of a click at once, and all three again if one of them fails.
void test('nothing of a click goes out if its first part cannot, and the next click does', async () => {
  const { got, told, tab } = browser();
  const answers = [true];
  const a = tab('a', { owner: 'person', isAsleep: () => answers.pop() ?? false });
  const click = await Promise.allSettled(['mouseMoved', 'mousePressed', 'mouseReleased'].map(a.mouse));
  assert.deepEqual(
    click.map(({ status }) => status),
    ['rejected', 'rejected', 'rejected'],
  );
  assert.deepEqual([got, told], [[], ['a noInput']]);
  await a.click();
  assert.deepEqual(got, ['a Moved', 'a Pressed', 'a Released']);
});

void describe('input that nobody waits for any more', () => {
  for (const when of ['at first', 'after a cut'])
    void test(`a failed ready request holds back the input ${when}`, async () => {
      const { tab, sent, ready } = browser();
      const fail = () => ready.set('a', Promise.reject(Error('not ready')));
      let cut = when === 'after a cut';
      const a = tab('a', {
        isRefused: (type) => {
          if (type !== 'keyDown' || !cut) return false;
          cut = false;
          fail();
          return true;
        },
      });
      if (when === 'at first') fail();
      await assert.rejects(a.key(), /not ready/);
      assert.deepEqual(sent, []);
      ready.delete('a');
      await a.key();
      assert.deepEqual(sent, ['a keyDown']);
    });

  void test('it never reaches the page, and what comes later does', async () => {
    const { got, tab } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    const a = tab('a', { isReady: promise });
    const click = Promise.allSettled(['mouseMoved', 'mousePressed', 'mouseReleased'].map(a.mouse));
    a.callOff();
    resolve();
    for (const { status } of await click) assert.equal(status, 'rejected');
    assert.deepEqual(got, []);
    await a.click();
    assert.deepEqual(got, ['a Moved', 'a Pressed', 'a Released']);
  });

  void test('nor does what had to go out again', async () => {
    const { got, tab } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    const a = tab('a', { isBack: promise });
    const key = a.key();
    await turn();
    a.callOff();
    resolve();
    await assert.rejects(key);
    assert.deepEqual(got, []);
  });

  void test('what may not go out by then does not', async () => {
    const { got, tab } = browser();
    const a = tab('a');
    await a.key(async () => false);
    assert.deepEqual(got, []);
    await a.key(async () => true);
    assert.deepEqual(got, ['a keyDown']);
  });

  void test('nor when it was allowed at first, but had to go out again', async () => {
    const { got, tab } = browser();
    const answers = [true, false];
    const a = tab('a', { isBack: Promise.resolve() });
    a.isConnected(true);
    await a.key(async () => {
      a.isConnected(false);
      return answers.shift() === true;
    });
    assert.deepEqual([got, answers], [[], []]);
  });

  void test('a button that is down in the page comes up all the same', async () => {
    const { got, tab } = browser();
    const a = tab('a');
    await a.mouse('mousePressed');
    const rest = Promise.allSettled(['mouseMoved', 'mouseReleased', 'mousePressed', 'mouseReleased'].map(a.mouse));
    a.callOff();
    const how = (await rest).map(({ status }) => status);
    assert.deepEqual(how, ['rejected', 'fulfilled', 'rejected', 'rejected']);
    assert.deepEqual(got, ['a Pressed', 'a Released']);
  });
});
