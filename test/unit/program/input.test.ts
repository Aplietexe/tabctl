// The line that all input goes through in Vivaldi, with tabs that only note what they get.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Coming } from '../../../src/program/relay/coming.ts';
import { Input } from '../../../src/program/relay/input.ts';
import { Line } from '../../../src/program/relay/line.ts';
import type { Child } from '../../../src/program/relay/worlds.ts';
import type { Heard, InFrame } from '../../../src/page/own-world/keys.ts';

const child = {} as Child;
interface Like {
  readonly owner?: 'agents' | 'person';
  readonly fails?: boolean;
  readonly isReady?: Promise<unknown>;
  /** The browser cuts the connection before the first command goes out. It is there again after this. */
  readonly isBack?: Promise<unknown>;
  /** The page is busy until then. */
  readonly isFree?: Promise<unknown>;
  /** The same, and what is asked in every frame before a press is not answered either. */
  readonly answers?: Promise<unknown>;
  /** The page begins to draw then. */
  readonly firstDrawing?: Promise<void>;
  /** What the wheel waits for, each time. */
  readonly forWheel?: () => Promise<void>;
  /** Chrome put the tab to sleep, and the person has not been there since. */
  readonly isAsleep?: () => boolean;
  /** How many events of the keyboard the page has heard, each time it is asked: a number is without those of Shift. */
  readonly hears?: () => number | Heard | InFrame | null | Promise<number | InFrame | null>;
  /** The same for the document of a frame in it that has the focus. */
  readonly frameHears?: () => number | null;
  /** The browser cuts its connection just when it shall get this. `press`: the one that brings the keyboard. */
  readonly isRefused?: (what: string) => boolean;
  /** The page takes texts without the keyboard. */
  readonly takesText?: true;
  /** Ends when the page asks something. */
  readonly asks?: Promise<void>;
  /** When time passes in the page, each time it is asked. */
  readonly passes?: () => Promise<void>;
}

/** The page has answered the press that takes the keyboard. A key right behind that press can be lost. */
const ANSWER = 'it answers';

function browser(vivaldi = true) {
  const got: string[] = [];
  const sent: string[] = [];
  /** Which tab each key ended up in. */
  const typed: string[] = [];
  let keyboard = '';
  const ready = new Map<string, Promise<unknown>>();
  /** The person is in the tab `front`, in the same window as all their others. */
  const persons = ['front', 'persons'].map((id) => ({ id, windowId: 1, active: id === 'front' }));
  const asleep = new Map<unknown, () => boolean>();
  const refused = new Map<unknown, (what: string) => boolean>();
  const channel = {
    ask: async (op: string, { tab, args, params }: { tab: string; args?: string[]; params?: { type?: string } }) => {
      if (op === 'ready') await ready.get(tab);
      if (op === 'tabs') return persons;
      if (op === 'api') return { width: asleep.get(args?.[0])?.() ? 0 : 800 };
      if (params?.type !== 'mousePressed') return {};
      if (refused.get(tab)?.('press')) throw new Error('Debugger is not attached to the tab.');
      keyboard = tab;
      steps.push(`${tab} has the keyboard`);
      await new Promise((next) => setTimeout(next, 20));
      steps.push(ANSWER);
      return {};
    },
  };
  /** In which order things happen around a key. */
  const steps: string[] = [];
  const wheels = new Map<unknown, () => Promise<void>>();
  /** Called when a page has kept a move for too long. */
  const kept: (() => void)[] = [];
  const wake = async (): Promise<boolean> => {
    for (const heard of kept.splice(0)) heard();
    return true;
  };
  const drawn = { forInput: async () => {}, forWheel: async ({ tab }: Line) => wheels.get(tab)?.(), wake };
  /** Which documents were told to hear nothing for a while. */
  const deaf: string[] = [];
  /** What the agent is told of. */
  const told: string[] = [];
  const report = ({ on, tab, why = on }: { on: string; tab: string; why?: string }) => told.push(`${tab} ${why}`);
  const all: Line[] = [];
  const outside = { vivaldi, drawn, channel, report, isConnected: () => false, lines: () => all };
  const input = new Input(outside as unknown as ConstructorParameters<typeof Input>[0]);
  const tab = (name: string, like: Like = {}) => {
    const { owner = 'agents', fails, isReady = Promise.resolve(), isBack, isFree, firstDrawing } = like;
    ready.set(name, isReady);
    if (like.forWheel) wheels.set(name, like.forWheel);
    if (like.isAsleep) asleep.set(name, like.isAsleep);
    if (like.isRefused) refused.set(name, like.isRefused);
    let isCut = isBack !== undefined;
    let connections = 1;
    const line: Line = {
      tab: name,
      owner,
      firstDrawing,
      inEveryFrame: async () => {
        await like.answers;
      },
      hasFramesIn: () => false,
      get connected() {
        return !isCut;
      },
      get connection() {
        return String(connections);
      },
      first: like.hears && { session: null, world: 1 },
      top: like.passes && { session: null, world: 1 },
      ownWorld: () => (like.takesText ? 1 : undefined),
      inFocus: async () => ({ session: 'frame', world: 2 }),
      cdp: async (
        method: string,
        { type = 'text', expression = '' }: { type?: string; expression?: string },
        to?: Child,
      ) => {
        if (/MessageChannel/.test(expression)) return like.passes?.();
        if (method === 'Runtime.evaluate') {
          if (/\(2000\)/.test(expression)) deaf.push(to === 'frame' ? `a frame in ${name}` : name);
          const heard = like.takesText ?? (await (to === 'frame' ? like.frameHears?.() : like.hears?.()));
          return { result: { value: typeof heard === 'number' ? { shift: 0, rest: heard, moved: 0 } : heard } };
        }
        if (isCut || like.isRefused?.(type)) throw new Error('Debugger is not attached to the tab.');
        if (type === 'mousePressed') keyboard = name;
        if (type === 'keyDown') typed.push(keyboard);
        if (type === 'keyDown') steps.push('the key');
        const what = `${name} ${type.replace('mouse', '')}`;
        sent.push(what);
        await new Promise((next) => setTimeout(next, 1));
        await isFree;
        if (fails) throw new Error('refused');
        got.push(what);
        return {};
      },
      asks: () => like.asks ?? new Promise(() => {}),
      cut: () => {},
      presses: () => {},
      whenConnected: async (run: () => Promise<void>) => {
        await isBack;
        isCut = false;
        return run();
      },
      once: (...given: Parameters<Line['once']>) => Line.prototype.once.apply(line, given),
    } as unknown as Line;
    all.push(line);
    const mouse = (type: string, buttons = 0) =>
      input.send(line, child, 'Input.dispatchMouseEvent', { type, x: 1, y: 1, buttons });
    const click = async (): Promise<void> => {
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await mouse(type);
    };
    const release = () => input.send(line, child, 'Input.dispatchKeyEvent', { type: 'keyUp', key: 'a' });
    const key = (may?: () => Promise<boolean>, key = 'a') =>
      input.send(line, child, 'Input.dispatchKeyEvent', { type: 'keyDown', key }, may);
    /** Down and up, as a text is typed. */
    const letter = async (): Promise<void> => {
      await key();
      await release();
    };
    const text = (text: string) => input.send(line, child, 'Input.insertText', { text });
    const wentOut = () => input.sent(line);
    const isConnected = (is: boolean): void => void ([isCut, connections] = [!is, connections + Number(is)]);
    const loads = (): void => void Object.assign(line, { first: { session: null, world: 2 } });
    return {
      line,
      mouse,
      click,
      key,
      release,
      letter,
      text,
      wentOut,
      loads,
      isConnected,
      callOff: () => input.callOff(line),
    };
  };
  const keepsMove = (): Promise<void> => new Promise((heard) => kept.push(heard));
  return { got, sent, typed, deaf, told, steps, input, tab, ready, keepsMove };
}

void test('a cancelled text does not take another turn when its page stays silent', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const { tab, sent, deaf } = browser();
  tab('b', { hears: () => null });
  const silent = Promise.withResolvers<number>();
  const a = tab('a', { hears: () => silent.promise });
  const text = assert.rejects(a.text('first'), /Nobody waits/);
  await new Promise((next) => setImmediate(next));
  assert.deepEqual(deaf, ['b']);
  a.callOff();
  t.mock.timers.tick(3_000);
  await new Promise((next) => setImmediate(next));
  silent.resolve(0);
  await text;
  assert.deepEqual([sent, deaf], [[], ['b']]);
});

void describe('input in Vivaldi', { concurrency: true }, () => {
  void test('nothing of another tab comes between a press and its release', async () => {
    const { got, tab } = browser();
    await Promise.all(['a', 'b', 'c', 'd'].map((name) => tab(name).click()));
    const presses = got.flatMap((one, at) => (one.endsWith('Pressed') ? [[one, got[at + 1]]] : []));
    assert.deepEqual(
      presses,
      ['a', 'b', 'c', 'd'].map((name) => [`${name} Pressed`, `${name} Released`]),
    );
  });

  void test('what a tab gets while its button is down keeps its order, also when nobody waits for an answer', async () => {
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
    assert.deepEqual(got.slice(0, 5), ['a Pressed', 'a Moved', 'a keyDown', 'a Released', 'b keyDown']);
  });

  void test('the release goes out right behind its press, and other tabs wait for its answer', async () => {
    const { got, sent, tab } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    const a = tab('a', { isFree: promise });
    const clicked = Promise.all([a.mouse('mousePressed'), a.mouse('mouseReleased')]);
    const other = tab('b').key();
    await new Promise((next) => setTimeout(next, 20));
    assert.deepEqual([sent, got], [['a Pressed', 'a Released'], []]);
    resolve();
    await Promise.all([clicked, other]);
    assert.deepEqual(got, ['a Pressed', 'a Released', 'b keyDown']);
  });

  void test('a move that the page keeps is handed over by a release beside it, but not while a button is down', async () => {
    const { sent, tab, keepsMove } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    const a = tab('a', { isFree: promise });
    const work = [a.mouse('mouseMoved')];
    await keepsMove();
    assert.deepEqual(sent, ['a Moved', 'a Released']);
    // The page would take the release for the end of what the person drags.
    work.push(a.mouse('mousePressed', 1), a.mouse('mouseMoved', 1));
    await keepsMove();
    assert.deepEqual(sent.slice(2), ['a Pressed', 'a Moved']);
    resolve();
    await Promise.all(work);
  });

  void test('a button that stays down holds nobody up for long, and neither does a press that failed', async () => {
    const { got, tab } = browser();
    const began = performance.now();
    await assert.rejects(tab('x', { fails: true }).mouse('mousePressed'));
    await tab('b').click();
    assert.ok(performance.now() - began < 500, 'a press that failed');
    await tab('a').mouse('mousePressed');
    await tab('b').click();
    assert.ok(performance.now() - began < 2_500, 'a button that stays down');
    assert.equal(got.at(-1), 'b Released');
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

  void test('what comes behind a wheel that waits for its page stays behind it, and other tabs do not wait', async () => {
    const { got, tab } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    const slow = tab('slow', { forWheel: () => promise });
    const all = Promise.all(['mouseWheel', 'mouseMoved', 'mousePressed', 'mouseReleased'].map(slow.mouse));
    const began = performance.now();
    await tab('b').click();
    await tab('b').click();
    assert.ok(performance.now() - began < 2_500, 'only the wheel can hold up the other tab');
    assert.ok(!got.some((one) => one.startsWith('slow')));
    resolve();
    await all;
    assert.deepEqual(
      got.filter((one) => one.startsWith('slow')),
      ['slow Wheel', 'slow Moved', 'slow Pressed', 'slow Released'],
    );
  });

  void test('a key that the page did not hear goes out again, and where it cannot be known it does not', async () => {
    const { got, tab } = browser();
    let asked = 0;
    // before and after each try: the third one arrives
    await tab('a', { hears: () => [4, 4, 4, 4, 4, 5][asked++]! }).key();
    assert.deepEqual(got.splice(0), ['a keyDown', 'a keyDown', 'a keyDown']);
    await tab('b', { hears: () => null }).key();
    assert.deepEqual(got.splice(0), ['b keyDown']);
  });

  void test('a page that heard only the Shift of a capital letter did not hear the letter', async () => {
    const { sent, typed, tab } = browser();
    const heard = [
      { shift: 0, rest: 4, moved: 0 },
      { shift: 1, rest: 4, moved: 0 },
      { shift: 1, rest: 4, moved: 0 },
      { shift: 1, rest: 5, moved: 0 },
    ];
    await tab('a', { hears: () => heard.shift()! }).key(undefined, 'S');
    assert.deepEqual(typed, ['a', 'a']);
    // Nobody presses Shift while it is down.
    assert.deepEqual(sent, ['a rawKeyDown', 'a keyDown', 'a keyDown']);
    const alone = [
      { shift: 2, rest: 5, moved: 0 },
      { shift: 3, rest: 5, moved: 0 },
    ];
    await tab('b', { hears: () => alone.shift()! }).key(undefined, 'Shift');
    assert.deepEqual(typed, ['a', 'a', 'b']);
  });

  void test('a page is busy after its click, and another tab types meanwhile: each key is in its own', async () => {
    const { typed, tab } = browser();
    let isFree = Promise.resolve();
    let count = 0;
    const a = tab('a', { hears: () => isFree.then(() => count++) });
    await a.click();
    isFree = new Promise((free) => setTimeout(free, 1_300));
    const slow = a.key();
    // Others wait for it, but not that long.
    await tab('b', { hears: () => count++ }).key();
    assert.deepEqual(typed, ['b']);
    await slow;
    assert.deepEqual(typed, ['b', 'a']);
  });

  void test('a page that stays busy gets its key all the same, in a turn of its own', { timeout: 10_000 }, async () => {
    const { typed, tab } = browser();
    const slow = tab('a', { hears: () => new Promise(() => {}) }).key();
    await tab('b').key();
    await slow;
    assert.deepEqual(typed, ['b', 'a']);
  });

  void test('the focus is in a frame: that one is asked, and told to hear nothing of what is for others', async () => {
    const { typed, deaf, tab } = browser();
    const heard = [4, 4, 4, 5];
    const hears = (): InFrame => ({ isInFrame: true, moved: 0 });
    await tab('a', { hears, frameHears: () => heard.shift()! }).key();
    assert.deepEqual(typed, ['a', 'a']);
    await tab('b').key();
    assert.deepEqual(deaf, ['a', 'a frame in a']);
  });

  void test('before each text the others are told to be deaf, before a key only those that can hear by now', async () => {
    const { deaf, tab } = browser();
    const a = tab('a', { hears: () => null });
    let count = 0;
    const b = tab('b', { hears: () => count++ });
    const isToldSo = (): boolean => deaf.splice(0).length > 0;
    await a.key();
    for (let i = 0; i < 20; i++) await b.key();
    assert.ok(deaf.length < 5, `${deaf.length} times`);
    assert.ok(isToldSo());
    const later = (): Promise<void> => new Promise((next) => setTimeout(next, 250));
    for (const happens of [async () => a.loads(), a.click, later]) {
      await happens();
      await b.key();
      assert.ok(isToldSo(), String(happens));
    }
    for (let i = 0; i < 3; i++) {
      await b.text('more');
      assert.ok(isToldSo());
    }
  });

  void test('a page that is busy is told once to be deaf, and holds up only the first text', async () => {
    const { deaf, tab } = browser();
    tab('busy', { hears: () => new Promise<number>(() => {}) });
    const a = tab('a', { hears: () => null });
    await a.text('one');
    const start = performance.now();
    for (let i = 0; i < 5; i++) await a.text('more');
    assert.ok(performance.now() - start < 100);
    assert.deepEqual(deaf, ['busy']);
  });

  void test('an agent types in its page that is stuck: that holds up the others only once', async () => {
    const { typed, tab } = browser();
    const slow = tab('stuck', { hears: () => new Promise<number>(() => {}) }).key();
    const start = performance.now();
    await tab('b').key();
    assert.ok(performance.now() - start < 4_500);
    assert.deepEqual(typed, ['b']);
    await slow;
  });

  // Its keys and what it is told come to it on two ways, and once it goes on it takes the keys first.
  void test('a page that is busy for a moment: no text goes out before it has said that it is deaf', async () => {
    const { tab } = browser();
    let isDeaf = false;
    const becomesDeaf = new Promise<number>((say) =>
      setTimeout(() => {
        isDeaf = true;
        say(0);
      }, 1_300),
    );
    tab('b', { hears: () => becomesDeaf });
    const wentOut: boolean[] = [];
    await tab('a', {
      hears: () => null,
      isRefused: (what) => what === 'text' && wentOut.push(isDeaf) === 0,
    }).text('one');
    assert.deepEqual(wentOut, [true]);
  });

  void test('all answers are late: a page that hears again by then is told once more before the text goes out', async () => {
    const { tab } = browser();
    const late = new Promise((next) => setTimeout(next, 3_100));
    let deafUntil = 0;
    const isDeaf = async (): Promise<number> => {
      deafUntil = performance.now() + 2_000;
      await late;
      return 0;
    };
    tab('b', { hears: isDeaf });
    const wentOut: boolean[] = [];
    const isRefused = (what: string): boolean => what === 'text' && wentOut.push(performance.now() < deafUntil) === 0;
    await tab('a', { hears: () => late.then(() => null), isRefused }).text('one');
    assert.deepEqual(wentOut, [true]);
  });

  void test('it was told to be deaf and does not answer, and then a click makes it hear: it is told again', async () => {
    const { deaf, tab } = browser();
    const b = tab('b', { hears: () => new Promise<number>(() => {}) });
    const a = tab('a', { hears: () => null });
    await a.text('one');
    await b.click();
    await a.text('two');
    assert.deepEqual(deaf, ['b', 'b']);
  });

  void test('a page that shall be deaf is busy until its own agent types: the frame in it stays as it was', async () => {
    const { deaf, tab } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    const isInFrame = { isInFrame: true, moved: 0 } as const;
    let count = 0;
    const b = tab('b', { hears: async () => promise.then(() => isInFrame), frameHears: () => count++ });
    await tab('a', { hears: () => null }).text('text');
    const key = b.key();
    await new Promise((next) => setTimeout(next, 50));
    resolve();
    await key;
    assert.deepEqual(
      deaf.filter((one) => one !== 'a'),
      ['b'],
    );
  });

  void test('a tab that was let go is told to be deaf once it is connected again', async () => {
    const { deaf, tab } = browser();
    const a = tab('a', { hears: () => null });
    const b = tab('b', { hears: () => null });
    await a.key();
    assert.deepEqual(deaf.splice(0), ['b']);
    a.isConnected(false);
    await b.key();
    assert.deepEqual(deaf, []);
    a.isConnected(true);
    await b.key();
    assert.deepEqual(deaf, ['a']);
  });

  void test('tabs connected while another is answering are all told to be deaf before the key', async () => {
    const { deaf, tab } = browser();
    const c = tab('c', { hears: () => null });
    c.isConnected(false);
    const b = tab('b', {
      hears: () => {
        c.isConnected(true);
        return null;
      },
    });
    b.isConnected(false);
    const hears = async (): Promise<number> => {
      await new Promise((next) => setTimeout(next, 100));
      b.isConnected(true);
      return 4;
    };
    await tab('a', { hears }).key(async () => {
      assert.deepEqual(deaf, ['b', 'c']);
      return false;
    });
  });

  void test('a frame that was never told to hear nothing, because its tab was let go, holds up nobody', async () => {
    const { tab } = browser();
    let isInFrame = true;
    const hears = (): InFrame | null => (isInFrame ? { isInFrame, moved: 0 } : null);
    const frameHears = (): number => {
      throw new Error('Debugger is not attached to the tab.');
    };
    const b = tab('b', { hears, frameHears });
    await tab('a', { hears: () => null }).text('text');
    for (const is of [false, true]) b.isConnected(is);
    isInFrame = false;
    const start = performance.now();
    await b.key();
    assert.ok(performance.now() - start < 1_000);
  });

  void test('its tab is let go while a frame is told to hear again: the key comes when it does so by itself', async () => {
    const { tab } = browser();
    let asked = 0;
    const frameHears = (): null => {
      if (++asked !== 2) return null;
      b.isConnected(false);
      setTimeout(() => b.isConnected(true), 10);
      throw new Error('Detached while handling command.');
    };
    const b = tab('b', { hears: () => ({ isInFrame: true, moved: 0 }), frameHears });
    await tab('a', { hears: () => null }).text('text');
    const start = performance.now();
    await b.key();
    assert.ok(performance.now() - start > 1_500);
  });

  void test('a key that closes its window has arrived', async () => {
    const { got, tab } = browser();
    const isGone = Promise.reject(new Error('This tab was closed.'));
    isGone.catch(() => {});
    let asked = 0;
    const a = tab('a', {
      isBack: isGone,
      hears: () => {
        if (++asked === 1) return 4;
        a.isConnected(false);
        throw new Error('Detached while handling command.');
      },
    });
    a.isConnected(true);
    await a.key();
    assert.deepEqual([got, asked], [['a keyDown'], 2]);
  });

  void test('a key whose release never arrives has done what it does', async () => {
    const { told, tab } = browser();
    await tab('a', { hears: () => 4 }).release();
    assert.deepEqual(told, []);
  });

  void test('a page that takes long to say that it did not hear the key gets it again', async () => {
    const { typed, tab } = browser();
    const heard = [4, 4, 4, 5];
    const hears = async (): Promise<number> => {
      await new Promise((next) => setTimeout(next, heard.length === 3 ? 5_000 : 500));
      return heard.shift()!;
    };
    await tab('a', { hears }).key();
    assert.deepEqual(typed, ['a', 'a']);
  });

  void test('with the key a page asks something: it is over at once, though the page says nothing any more', async () => {
    const { typed, tab } = browser();
    const asks = Promise.withResolvers<void>();
    let isAsked = false;
    const hears = (): number | Promise<number> => {
      if (!isAsked) return ((isAsked = true), 4);
      asks.resolve();
      return new Promise(() => {});
    };
    const start = performance.now();
    await tab('a', { hears, asks: asks.promise }).key();
    assert.ok(performance.now() - start < 2_000);
    assert.deepEqual(typed, ['a']);
  });

  void test('an empty text goes out once, though the page hears nothing of it', async () => {
    const { got, tab } = browser();
    await tab('a', { hears: () => 4 }).text('');
    assert.deepEqual(got, ['a text']);
  });

  void test('an empty composition has no deadline left over from an earlier key', async () => {
    const { tab, input, got } = browser();
    tab('b', { hears: () => null });
    const a = tab('a');
    await a.key();
    assert.ok(input.notAfter(a.line, 'Input.dispatchKeyEvent', { text: '' }));
    assert.ok(input.notAfter(a.line, 'Input.imeSetComposition', { text: 'a' }));
    assert.equal(input.notAfter(a.line, 'Input.imeSetComposition', { text: '' }), undefined);
    await input.send(a.line, null, 'Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    assert.deepEqual(got, ['a keyDown', 'a text']);
  });

  void test('a key refused as too late stays ahead of the next text, but another tab goes on', async () => {
    const { tab, got } = browser();
    const a = tab('a');
    const b = tab('b', { hears: () => null });
    const send = a.line.cdp.bind(a.line);
    a.line.cdp = async (method) => {
      assert.equal(method, 'Input.dispatchKeyEvent');
      assert.ok(a.wentOut());
      a.line.cdp = send;
      await b.key();
      throw Error('tooLate');
    };
    await Promise.all([a.key(), a.text('second')]);
    assert.deepEqual(got, ['b keyDown', 'a keyDown', 'a text']);
    assert.equal(a.wentOut(), 2);
  });

  for (const what of ['text', 'capital'])
    void test(`a cancelled ${what} refused as too late stops there and only a Shift already sent counts`, async () => {
      const { tab, sent, steps, deaf } = browser();
      tab('b', { hears: () => null });
      const a = tab('a', {
        isRefused: (type) => {
          if (type !== 'text' && type !== 'keyDown') return false;
          a.callOff();
          throw Error('tooLate');
        },
      });
      await assert.rejects(what === 'text' ? a.text('first') : a.key(undefined, 'A'), /Nobody waits/);
      assert.deepEqual([steps, deaf], [['a has the keyboard', ANSWER], ['b']]);
      assert.deepEqual([sent, a.wentOut()], what === 'text' ? [[], 0] : [['a rawKeyDown'], 1]);
    });

  void test('a lost reply after the browser took the key counts as sent and is not repeated', async () => {
    const { tab, got } = browser();
    const a = tab('a', { hears: () => (got.length ? null : 0) });
    const send = a.line.cdp.bind(a.line);
    a.line.cdp = async (...args) => {
      const reply = await send(...args);
      if (args[0] !== 'Input.dispatchKeyEvent') return reply;
      a.isConnected(false);
      throw Error('Detached while handling command.');
    };
    await a.key();
    assert.deepEqual([got, a.wentOut()], [['a keyDown'], 1]);
  });

  void test('a veto after a cut ends the key even when the page says it heard nothing', async () => {
    const { tab, got } = browser();
    let attempts = 0;
    const a = tab('a', { hears: () => got.length, isRefused: (type) => type === 'keyDown' && !attempts++ });
    let asked = 0;
    await a.key(async () => ++asked !== 2);
    assert.deepEqual([got, asked, a.wentOut()], [[], 2, 0]);
  });

  void test('a text that goes into a page of the person without the keyboard has gone out', async () => {
    const { got, tab } = browser();
    const persons = tab('persons', { owner: 'person', takesText: true });
    await persons.text('abc');
    assert.deepEqual([got, persons.wentOut()], [[], 1]);
  });

  void test('a page that stands still when its turn comes gets its click only when it goes on', async () => {
    const { got, tab } = browser();
    const other = Promise.withResolvers<void>();
    const prints = Promise.withResolvers<void>();
    let asked = 0;
    const holds = tab('a', { isFree: other.promise });
    const waits = tab('b', { passes: () => (++asked === 1 ? Promise.resolve() : prints.promise) });
    const work = [holds.mouse('mousePressed'), waits.mouse('mousePressed'), waits.mouse('mouseReleased')];
    await new Promise((next) => setTimeout(next, 130));
    assert.equal(asked, 1);
    // It has its turn, and has begun to stand still in the meantime.
    other.resolve();
    void holds.mouse('mouseReleased');
    await new Promise((next) => setTimeout(next, 50));
    assert.deepEqual([asked, got], [2, ['a Pressed', 'a Released']]);
    prints.resolve();
    await Promise.all(work);
    assert.deepEqual(got.slice(2), ['b Pressed', 'b Released']);
  });

  void test('no tab gets anything while the print window of another is open, but a click that has begun ends', async () => {
    const { got, input, tab } = browser();
    const [a, b] = [tab('a'), tab('b')];
    await a.mouse('mousePressed');
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    input.prints(first.promise);
    input.prints(second.promise);
    await a.mouse('mouseReleased');
    const work = b.mouse('mousePressed');
    first.resolve();
    await new Promise((next) => setTimeout(next, 30));
    assert.deepEqual(got, ['a Pressed', 'a Released']);
    // also when tabctl could not close it
    second.reject(Error('it is gone'));
    await work;
    assert.deepEqual(got.slice(2), ['b Pressed']);
  });

  void test('a print window that lies over its own tab only holds up no other', async () => {
    const { got, input, tab } = browser();
    input.prints(undefined);
    await tab('b').mouse('mousePressed');
    assert.deepEqual(got, ['b Pressed']);
  });

  for (const vivaldi of [true, false])
    void test(`${vivaldi ? 'Vivaldi' : 'Chrome'}: a page is not asked before each key, but again when something prints`, async () => {
      const { typed, input, tab } = browser(vivaldi);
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
      input.prints(Promise.resolve());
      const before = asked;
      const last = a.letter();
      await new Promise((next) => setTimeout(next, 30));
      assert.deepEqual([asked, typed.length], [before + 1, 20]);
      resolve();
      await last;
      assert.equal(typed.length, 21);
    });

  void test('in Chrome a print window takes no input of other tabs', async () => {
    const { got, input, tab } = browser(false);
    input.prints(new Promise(() => {}));
    await tab('a').mouse('mousePressed');
    assert.deepEqual(got, ['a Pressed']);
  });

  void test('a mouse that only moves over a tab does not bring it the keyboard', async () => {
    const { typed, tab } = browser();
    // of such a page nobody learns that a key went elsewhere
    const [a, b] = [tab('a', { hears: () => null }), tab('b', { hears: () => null })];
    await a.key();
    await b.mouse('mouseMoved');
    await b.key();
    assert.deepEqual(typed, ['a', 'b']);
  });

  void test('a page that was made deaf and is busy gets its key only when it hears again', async () => {
    const { steps, tab } = browser();
    let count = 0;
    let isFree = Promise.resolve();
    const a = tab('a', { hears: () => isFree.then(() => count++) });
    await a.key();
    // another agent types, so this one is told to be deaf, and then it is busy for a while
    await tab('b', { hears: () => count++ }).key();
    isFree = new Promise((free) => setTimeout(free, 500)).then(() => void steps.push('it hears again'));
    steps.length = 0;
    await a.key();
    assert.deepEqual(steps, ['a has the keyboard', ANSWER, 'it hears again', 'the key']);
  });

  void test('a page that never hears it: the script is told, and other tabs go on', async () => {
    const { got, told, tab } = browser();
    await assert.rejects(tab('a', { hears: () => 0 }).key());
    assert.deepEqual(told, ['a keyLost']);
    assert.ok(got.splice(0).length > 1);
    await tab('b').key();
    assert.deepEqual(got, ['b keyDown']);
  });

  void test('a key that never arrived is not down, or all that comes next would be taken for a part of it', async () => {
    const coming = new Coming();
    const down = { type: 'keyDown', key: 'a' };
    const fails = coming.run(down, Promise.resolve(), async (step) => {
      step.goes();
      throw Error('lost');
    });
    await assert.rejects(fails);
    assert.equal(await coming.run({ type: 'mouseMoved' }, Promise.resolve(), async (step) => step.isHeld()), false);
  });

  void test('an old refusal after a failed ready request does not erase a newer text', async () => {
    const { tab, ready, got } = browser();
    tab('b', { hears: () => null });
    const a = tab('a');
    const sent = Promise.withResolvers<void>();
    const late = Promise.withResolvers<void>();
    const send = a.line.cdp.bind(a.line);
    a.line.cdp = async () => {
      a.line.cdp = send;
      sent.resolve();
      await late.promise;
      throw Error('tooLate');
    };
    const old = assert.rejects(a.text('first'), /Nobody waits/);
    await sent.promise;
    ready.set('a', Promise.reject(Error('not ready')));
    await assert.rejects(a.key(), /not ready/);
    ready.delete('a');
    await a.text('next');
    const before = a.wentOut();
    late.resolve();
    await old;
    assert.deepEqual([got, a.wentOut()], [['a text'], before]);
  });

  void test('a key that is not wanted any more is not taken for one that went astray', async () => {
    const { got, tab } = browser();
    await tab('a', { hears: () => 0 }).key(async () => false);
    assert.deepEqual(got, []);
  });

  for (const owner of ['agents', 'person'] as const)
    void test(`nothing comes between the last question whether a key may go out and the key: a tab of ${owner}`, async () => {
      const { steps, tab } = browser();
      const key = tab('persons', { owner }).key(async () => {
        // the page answers after a while
        await new Promise((next) => setTimeout(next, 5));
        steps.push('it may');
        return true;
      });
      await key;
      const all = ['persons has the keyboard', ANSWER, 'it may', 'the key'];
      // From the person it is taken only when the key goes out, and given back right behind it.
      const lent = [
        'it may',
        'persons has the keyboard',
        'the key',
        'front has the keyboard',
        'front has the keyboard',
      ];
      if (owner === 'agents') assert.deepEqual(steps, all);
      else
        assert.deepEqual(
          steps.filter((step) => step !== ANSWER),
          lent,
        );
    });

  // A press takes the keyboard. Between the question of another tab and its text it would get that text.
  void test('a page does not answer before its press, and others have their turn: the press waits for its own', async () => {
    const { got, tab } = browser();
    const answers = new Promise((free) => setTimeout(free, 2_300));
    const pressing = tab('a', { answers }).mouse('mousePressed');
    await new Promise((next) => setTimeout(next, 100));
    await tab('b').key(async () => {
      await new Promise((next) => setTimeout(next, 600));
      return true;
    });
    assert.deepEqual(got, ['b keyDown']);
    await pressing;
    assert.deepEqual(got, ['b keyDown', 'a Pressed']);
  });

  // After 3.5 s without an answer the key went out unseen, and counted as typed wherever it went.
  void test('a page is slow to say what it has heard: a key that it does not get is typed again all the same', async () => {
    const { typed, tab } = browser();
    const free = new Promise((done) => setTimeout(done, 4_500));
    // The first key goes elsewhere.
    await tab('a', { hears: () => free.then(() => (typed.length < 2 ? 0 : 1)) }).key();
    assert.equal(typed.length, 2);
  });

  void test('keys go elsewhere for long, and then the page is slow to answer: they are typed again until one is there', async () => {
    const { tab } = browser();
    const start = performance.now();
    const passed = (): number => performance.now() - start;
    let heard = 0;
    const hears = async (): Promise<number> => {
      const ms = passed() < 3_200 ? 3_200 - passed() : passed() > 8_200 && passed() < 11_000 ? 700 : 350;
      await new Promise((next) => setTimeout(next, ms));
      return heard;
    };
    const isRefused = (what: string): boolean => {
      if (what === 'keyDown' && passed() > 11_000) heard++;
      return false;
    };
    await tab('a', { hears, isRefused }).key();
    assert.equal(heard, 1);
  });

  void test('its answers come a bit too late, but before the key goes out: it is known then that it went elsewhere', async () => {
    const { typed, tab } = browser();
    const later = (ms: number): Promise<void> => new Promise((next) => setTimeout(next, ms));
    tab('b', { hears: () => later(150).then(() => 0) });
    const start = performance.now();
    const hears = async (): Promise<number> => {
      await later(performance.now() - start < 3_000 ? 3_200 : 550);
      return typed.length > 1 ? 1 : 0;
    };
    await tab('a', { hears }).key();
    assert.deepEqual(typed, ['a', 'a']);
  });

  void test('each answer of a page comes too late: its key goes out all the same', async () => {
    const { typed, tab } = browser();
    let isFirst = true;
    const hears = async (): Promise<number> => {
      await new Promise((next) => setTimeout(next, isFirst ? 3_200 : 700));
      isFirst = false;
      return 0;
    };
    await tab('a', { hears }).key();
    assert.deepEqual(typed, ['a']);
  });

  void test('a key waits for its connection: the others are told to be deaf only once it is there', async () => {
    const { deaf, tab } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    tab('b', { hears: () => null });
    const key = tab('a', { hears: () => null, isBack: promise }).key();
    await new Promise((next) => setTimeout(next, 100));
    assert.deepEqual(deaf, []);
    resolve();
    await key;
    assert.deepEqual(deaf, ['b']);
  });

  void test('a key has its connection again in the turn of another tab: it takes the keyboard after that', async () => {
    const { steps, tab } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    const key = tab('a', { isBack: promise }).key();
    await tab('b').key(async () => {
      resolve();
      await new Promise((next) => setTimeout(next, 100));
      return true;
    });
    await key;
    assert.deepEqual(
      steps.filter((step) => step !== ANSWER),
      ['b has the keyboard', 'the key', 'a has the keyboard', 'the key'],
    );
  });

  void test('a key is refused because its connection was cut: before it goes out again the others are told again', async () => {
    const { typed, deaf, tab } = browser();
    const refused = [true];
    tab('b', { hears: () => null });
    await tab('a', { isRefused: (what) => what === 'keyDown' && (refused.pop() ?? false) }).key();
    assert.deepEqual([typed, deaf], [['a'], ['b', 'b']]);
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
      await new Promise((next) => setTimeout(next, 50));
      assert.deepEqual([got, left], [order, []]);
    });

  void test('the press that takes the keyboard is refused: it is taken again before the key goes out', async () => {
    const { typed, tab } = browser();
    const refused = [true];
    await tab('b').key();
    await tab('a', { isRefused: (what) => what === 'press' && (refused.pop() ?? false) }).key();
    assert.deepEqual(typed, ['b', 'a']);
  });

  void test('a key goes out again after a cut, and whether it may takes long: it waits for its turn', async () => {
    const { typed, tab } = browser();
    const refused = [true];
    const isAsked = Promise.withResolvers<void>();
    let asked = 0;
    const key = tab('a', { isRefused: (what) => what === 'keyDown' && (refused.pop() ?? false) }).key(async () => {
      if (++asked !== 2) return true;
      isAsked.resolve();
      await new Promise((next) => setTimeout(next, 1_300));
      return true;
    });
    await isAsked.promise;
    await tab('b').key();
    await key;
    assert.deepEqual(typed, ['b', 'a']);
  });

  void test('its connection is cut, and whether it may go out takes long then: it waits for its turn again', async () => {
    const { typed, tab } = browser();
    const isAsked = Promise.withResolvers<void>();
    let asked = 0;
    const cut = tab('cut', { isBack: Promise.resolve() });
    cut.isConnected(true);
    const key = cut.key(async () => {
      if (++asked === 1) cut.isConnected(false);
      if (asked !== 2) return true;
      isAsked.resolve();
      await new Promise((next) => setTimeout(next, 1_300));
      return true;
    });
    await isAsked.promise;
    await tab('b').key();
    await key;
    assert.deepEqual(typed, ['b', 'cut']);
  });

  void test('a press goes out again after a cut: it waits for its turn, and the next key goes to its own tab', async () => {
    const { got, typed, tab } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    const pressing = tab('a', { isBack: promise }).mouse('mousePressed');
    const b = tab('b');
    await b.key(async () => {
      resolve();
      await new Promise((next) => setTimeout(next, 100));
      return true;
    });
    await pressing;
    await b.key();
    assert.deepEqual(
      [got, typed],
      [
        ['b keyDown', 'a Pressed', 'b keyDown'],
        ['b', 'b'],
      ],
    );
  });

  for (const owner of ['agents', 'person'] as const)
    void test(`whether a key may go out takes so long that others have their turn: it is asked again, a tab of ${owner}`, async () => {
      const { typed, tab } = browser();
      let asked = 0;
      const key = tab('persons', { owner }).key(async () => {
        if (++asked === 1) await new Promise((next) => setTimeout(next, 1_300));
        return true;
      });
      await tab('b').key();
      assert.deepEqual([asked, typed], [1, ['b']]);
      await key;
      assert.deepEqual([asked, typed], [2, ['b', 'persons']]);
    });

  void test('a key that goes out again, after the browser cut the connection, lands in its own tab', async () => {
    const { typed, tab } = browser();
    const { promise, resolve } = Promise.withResolvers<void>();
    const key = tab('cut', { isBack: promise }).key();
    // it waits for that one, but not for ever
    await tab('b').key();
    resolve();
    await key;
    await tab('b').key();
    assert.deepEqual(typed, ['b', 'cut', 'b']);
  });
});

// Playwright sends the three commands of a click at once, and all three again if one of them fails.
void test('nothing of a click goes out if its first part cannot, and the next click does', async () => {
  const { got, told, tab } = browser(false);
  const answers = [true];
  const a = tab('a', { owner: 'person', isAsleep: () => answers.pop() ?? false });
  const click = await Promise.allSettled(['mouseMoved', 'mousePressed', 'mouseReleased'].map(a.mouse));
  assert.deepEqual(
    click.map(({ status }) => status),
    ['rejected', 'rejected', 'rejected'],
  );
  assert.deepEqual([got, told], [[], ['a asleep']]);
  await a.click();
  assert.deepEqual(got, ['a Moved', 'a Pressed', 'a Released']);
});

for (const vivaldi of [true, false])
  void describe(`input that nobody waits for any more, ${vivaldi ? 'Vivaldi' : 'Chrome'}`, () => {
    for (const when of ['at first', 'after a cut'])
      void test(`a failed ready request holds back the input ${when}`, async () => {
        const { tab, sent, ready } = browser(vivaldi);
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
      const { got, tab } = browser(vivaldi);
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
      const { got, tab } = browser(vivaldi);
      const { promise, resolve } = Promise.withResolvers<void>();
      const a = tab('a', { isBack: promise });
      const key = a.key();
      await new Promise((next) => setTimeout(next, 5));
      a.callOff();
      resolve();
      await assert.rejects(key);
      assert.deepEqual(got, []);
    });

    void test('what may not go out by then does not', async () => {
      const { got, tab } = browser(vivaldi);
      const a = tab('a');
      await a.key(async () => false);
      assert.deepEqual(got, []);
      await a.key(async () => true);
      assert.deepEqual(got, ['a keyDown']);
    });

    void test('nor when it was allowed at first, but had to go out again', async () => {
      const { got, tab } = browser(vivaldi);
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
      const { got, tab } = browser(vivaldi);
      const a = tab('a');
      await a.mouse('mousePressed');
      const rest = Promise.allSettled(['mouseMoved', 'mouseReleased', 'mousePressed', 'mouseReleased'].map(a.mouse));
      a.callOff();
      const how = (await rest).map(({ status }) => status);
      assert.deepEqual(how, ['rejected', 'fulfilled', 'rejected', 'rejected']);
      assert.deepEqual(got, ['a Pressed', 'a Released']);
    });
  });
