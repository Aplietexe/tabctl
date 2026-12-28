// Which frame the mouse is in, and who hears that it comes and goes, in pages with frames in frames. That browsers answer
// like this imitation is seen in test/system/browser-side/over.test.ts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import * as fc from 'fast-check';
import { Input } from '../../../src/program/relay/input.ts';
import type { Line } from '../../../src/program/relay/line.ts';
import {
  boxOf,
  edges,
  intoFrame,
  type Model,
  passed,
  type Point,
  type Way,
  wayTo,
} from '../../../src/program/relay/over.ts';
import type { Child } from '../../../src/program/relay/worlds.ts';
import type { JsonObject } from '../../../src/shared/channel.ts';

/** Its frames lie side by side. `scrolled`: so far down is the page. */
interface Frame {
  readonly id: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly scrolled: number;
  readonly inner: readonly Frame[];
}

const isIn = ({ left, top, width, height }: Frame, { x, y }: Point): boolean =>
  x >= left && y >= top && x < left + width && y < top + height;
const all = (frame: Frame): Frame[] => [frame, ...frame.inner.flatMap(all)];

const page: fc.Arbitrary<Frame> = fc
  .array(fc.record({ parts: fc.integer({ min: 0, max: 3 }), gap: fc.nat(30), scrolled: fc.nat(500) }), {
    minLength: 13,
    maxLength: 13,
  })
  .map((given) => {
    let count = 0;
    const make = (left: number, top: number, width: number, height: number, depth: number): Frame => {
      const { parts = 0, gap = 3, scrolled = 0 } = given[count % given.length] ?? {};
      const id = `frame ${count++}`;
      const each = Math.floor(width / Math.max(parts, 1)) - 2 * gap;
      const inner =
        depth === 0 || each < 5
          ? []
          : Array.from({ length: parts }, (_, i) =>
              make(gap + i * (each + 2 * gap), gap, each, height - 2 * gap, depth - 1),
            );
      return { id, left, top, width, height, scrolled, inner };
    };
    return make(0, 0, 1200, 800, 2);
  });
const point = fc.record({ x: fc.nat(1199), y: fc.nat(799) });

type Goes = (child: Child, params: JsonObject) => Promise<unknown>;
/** For a page half a pixel before a frame is that frame already. */
function documentOf(frame: Frame) {
  const parts = new Map(frame.inner.map((one) => [one, {}]));
  const itself = {};
  return {
    elementFromPoint: (x: number, y: number) =>
      parts.get(frame.inner.find((one) => isIn(one, { x: Math.round(x), y: Math.round(y) })) ?? frame) ?? itself,
  };
}
/** A browser with this page. Notes what goes to whom. `isFree`: a frame that is stuck answers nothing at all. */
function browserWith(
  top: Frame,
  goes: Goes = async () => {},
  isFree: (child: Child) => Promise<unknown> = async () => {},
) {
  const frames = all(top);
  const sessionOf = ({ id }: Frame): Child => (id === top.id ? null : `session of ${id}`);
  const at = (child: Child): Frame => frames.find((frame) => sessionOf(frame) === child) ?? top;
  const node = (frame: Frame): number => frames.indexOf(frame) + 1;
  const got: string[] = [];
  const cdp = async (method: string, params: JsonObject, child: Child = null): Promise<JsonObject> => {
    const here = at(child);
    await isFree(child);
    const { x, y, type, backendNodeId } = params as unknown as Point & { type?: string; backendNodeId: number };
    const { expression = '' } = params as { expression?: string };
    if (expression.startsWith('[innerWidth'))
      return { result: { value: [here.width, here.height, 0, here.scrolled, 1] } };
    if (method === 'Runtime.evaluate')
      return { result: { value: runInNewContext(expression, { document: documentOf(here) }) } };
    if (method === 'DOM.getNodeForLocation' && !isIn({ ...here, left: 0, top: here.scrolled }, { x, y }))
      throw Error('No node found at given location');
    if (method === 'DOM.getNodeForLocation')
      return { backendNodeId: node(here.inner.find((one) => isIn(one, { x, y: y - here.scrolled })) ?? here) };
    const frame = frames[backendNodeId - 1] ?? top;
    if (method === 'DOM.describeNode') return { node: { frameId: frame.id } };
    if (method === 'DOM.getBoxModel') {
      const [right, low] = [frame.left + frame.width, frame.top + frame.height];
      const quad = [frame.left, frame.top, right, frame.top, right, low, frame.left, low];
      return { model: { content: quad, border: quad, width: frame.width, height: frame.height } };
    }
    got.push(`${here.id} ${type} ${x},${y}`);
    await goes(child, params);
    return {};
  };
  const line = {
    tab: 'a',
    owner: 'agents',
    hasFramesIn: (child: Child) => at(child).inner.length > 0,
    ownWorld: () => 1,
    childOf: (id: string) => frames.map((one) => [one.id, sessionOf(one)] as const).find(([its]) => its === id)?.[1],
    isFrame: () => false,
    presses: () => {},
    connected: true,
    inEveryFrame: async () => [],
    cdp,
    once: (method: string, params: JsonObject, child: Child) => cdp(method, params, child),
  } as unknown as Line;
  return { line, got, at };
}

/** From the page to the innermost frame at this point, with the place in it. */
function directly(frame: Frame, at: Point): (Point & { readonly id: string })[] {
  const next = frame.inner.find((one) => isIn(one, at));
  const inside = next ? directly(next, { x: at.x - next.left, y: at.y - next.top }) : [];
  return [{ id: frame.id, ...at }, ...inside];
}

test('the mouse is in the innermost frame there, at its place in it', async () => {
  await fc.assert(
    fc.asyncProperty(page, point, async (top, to) => {
      const { line, at } = browserWith(top);
      const way = (await wayTo(line, to)).map(({ child, x, y }) => ({ id: at(child).id, x, y }));
      assert.deepEqual(way, directly(top, to));
    }),
  );
});

test('those that it leaves hear it, and those around the frames that it comes into', async () => {
  await fc.assert(
    fc.asyncProperty(page, point, point, async (top, from, to) => {
      const { line, at } = browserWith(top);
      const [before, now]: Way[] = [await wayTo(line, from), await wayTo(line, to)];
      assert.ok(before && now);
      const heard = (await passed(line, before, now)).map(({ child, x, y }) => {
        const here = at(child);
        if (x < 0 || y < 0 || x >= here.width || y >= here.height) return `left ${here.id}`;
        // A page counts to a frame what touches it, a browser only what is in it.
        assert.ok(!here.inner.some((one) => isIn(one, { x, y })), 'the browser gives it to the page');
        const over = here.inner.find(
          (one) => x + 1 > one.left && x < one.left + one.width && isIn(one, { x: one.left, y }),
        );
        return `over ${over?.id}`;
      });
      const ids = (way: Way): string[] => way.map(({ child }) => at(child).id);
      const only = (these: string[], others: string[]): string[] => these.filter((id) => !others.includes(id));
      // Frames without a gap have others beside them and the end of the page above.
      const isFree = (id: string): boolean => all(top).some((one) => one.id === id && one.top > 0);
      assert.deepEqual(heard, [
        ...only(ids(before), ids(now)).map((id) => `left ${id}`),
        ...only(ids(now), ids(before))
          .filter(isFree)
          .map((id) => `over ${id}`),
      ]);
    }),
  );
});

const scrolled = { x: 0, y: 0 };

test('it leaves also a frame that was scrolled to where the mouse is now', async () => {
  const quad = [100, 100, 400, 100, 400, 300, 100, 300] as const;
  const box = boxOf({ content: quad, border: quad, width: 300, height: 200 }, 1);
  const before: Way = [
    { child: null, x: 150, y: 120, inner: { node: 1, box, around: { width: 1200, height: 800, scrolled, scale: 1 } } },
    { child: 'inner', x: 50, y: 20 },
  ];
  const heard = await passed(browserWith(around).line, before, [{ child: null, x: 160, y: 130 }]);
  assert.deepEqual(heard, [{ child: 'inner', x: -1, y: 30 }]);
});

test('a frame that is turned and has another size: there and back is the same place', async () => {
  const part = fc.double({ min: -900, max: 900, noNaN: true });
  await fc.assert(
    fc.property(
      part,
      part,
      fc.double({ min: 0, max: 6.28, noNaN: true }),
      fc.double({ min: 0.2, max: 4, noNaN: true }),
      point,
      (left, top, turn, scale, at) => {
        const [width, height] = [300, 200];
        const [cos, sin] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
        const corner = (x: number, y: number): [number, number] => [left + x * cos - y * sin, top + x * sin + y * cos];
        const quad = [
          ...corner(0, 0),
          ...corner(width, 0),
          ...corner(width, height),
          ...corner(0, height),
        ] as Model['content'];
        const inside = intoFrame(boxOf({ content: quad, border: quad, width, height }, 1), at);
        const [x, y] = corner(inside.x, inside.y);
        // One that is not turned and almost as large as it says is put on a whole pixel, and taken for as large.
        const isWhole = quad[1] === quad[3] && quad[0] === quad[6] && Math.abs(scale - 1) * width < 0.51;
        const less = isWhole ? 0.8 + Math.abs(scale - 1) * Math.hypot(at.x - left, at.y - top) : 0.001;
        assert.ok(Math.hypot(x - at.x, y - at.y) < less);
      },
    ),
    { examples: [[100.3, 50.2, 0, 0.998, { x: 399, y: 249 }]] },
  );
});

test('a frame that is seen from the side: what is farther away is smaller', async () => {
  await fc.assert(
    fc.property(
      fc.double({ min: -1.2, max: 1.2, noNaN: true }),
      fc.double({ min: 400, max: 2000, noNaN: true }),
      fc.nat(40),
      fc.nat(499),
      fc.nat(399),
      (turn, far, border, right, down) => {
        // As CSS turns it around the middle of its height, seen from `far` pixels before its middle.
        const seen = (x: number, y: number): [number, number] => {
          const less = far / (far + (x - 250) * Math.sin(turn));
          return [650 + (x - 250) * Math.cos(turn) * less, 220 + (y - 200) * less];
        };
        const quad = (by: number) =>
          [
            ...seen(by, by),
            ...seen(500 - by, by),
            ...seen(500 - by, 400 - by),
            ...seen(by, 400 - by),
          ] as Model['content'];
        const [x, y] = seen(right, down);
        const model = { content: quad(border), border: quad(0), width: 500, height: 400 };
        const inside = intoFrame(boxOf(model, 1), { x, y });
        const less = model.content[1] === model.content[3] ? 0.8 : 0.01;
        assert.ok(Math.hypot(inside.x + border - right, inside.y + border - down) < less, JSON.stringify(inside));
      },
    ),
  );
});

test('its edges are right outside of each side, by less than a pixel of the screen too', () => {
  const quad = [100, 50, 400, 50, 400, 250, 100, 250] as const;
  const box = boxOf({ content: quad, border: quad, width: 300, height: 200 }, 2);
  const beyond = [0.5, 0.45, 0.25, 0.125];
  assert.deepEqual(edges(box, { x: 150, y: 120 }, 2), [
    ...beyond.map((by) => ({ x: 100 - by, y: 120 })),
    ...beyond.map((by) => ({ x: 150, y: 50 - by })),
    ...beyond.map((by) => ({ x: 400 + by, y: 120 })),
    ...beyond.map((by) => ({ x: 150, y: 250 + by })),
  ]);
});

const LIMIT = { timeout: 5_000 };
const inner: Frame = { id: 'inner', left: 100, top: 100, width: 300, height: 200, scrolled: 0, inner: [] };
const around: Frame = { id: 'page', left: 0, top: 0, width: 1200, height: 800, scrolled: 0, inner: [inner] };
const mouse = (line: Line, vivaldi: boolean) => {
  const channel = { ask: async () => ({ width: 800 }) };
  const drawn = { wake: async () => {}, forInput: async () => {}, forWheel: async () => {} };
  const outside = { vivaldi, channel, drawn, report: () => {}, isConnected: () => true };
  const input = new Input(outside as unknown as ConstructorParameters<typeof Input>[0]);
  return (type: string, x: number, y: number, buttons = 0, modifiers = 0) =>
    input.send(line, null, 'Input.dispatchMouseEvent', { type, x, y, buttons, modifiers });
};
const click = async (send: ReturnType<typeof mouse>, x: number, y: number): Promise<void> => {
  await send('mouseMoved', x, y);
  await send('mousePressed', x, y, 1);
  await send('mouseReleased', x, y);
};
const BOTH = [true, false] as const;
const nameOf = (vivaldi: boolean): string => (vivaldi ? 'Vivaldi' : 'Chrome');

test('Chrome: slow frames hear the mouse come over the frame inside', async ({ mock }) => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const outer = { ...inner, id: 'outer', inner: [inner] };
  const { line, got } = browserWith({ ...around, inner: [outer] });
  const cdp = line.cdp.bind(line);
  line.cdp = async (method, params, child) => {
    const reply = await cdp(method, params, child);
    if (method === 'DOM.getNodeForLocation') mock.timers.tick(2_000);
    return reply;
  };
  await mouse(line, false)('mouseMoved', 230, 230);
  assert.ok(got.some((event) => event.startsWith('outer mouseMoved ')));
});

test('Vivaldi: a frame went away before it got its press: the page gets it, where it was aimed', async () => {
  const { line, got } = browserWith(around, async (child, { type }) => {
    if (child !== null && type === 'mousePressed') throw Error('Session with given id not found.');
  });
  const send = mouse(line, true);
  await send('mouseMoved', 150, 120);
  await send('mousePressed', 150, 120, 1);
  assert.deepEqual(got.slice(-2), ['inner mousePressed 50,20', 'page mousePressed 150,120']);
});

for (const vivaldi of BOTH) {
  test(`${nameOf(vivaldi)}: a frame that is stuck when the mouse leaves it holds nothing up`, LIMIT, async () => {
    let isStuck = false;
    const free = async (child: Child): Promise<void> => {
      if (child !== null && isStuck) await new Promise(() => {});
    };
    const { line, got } = browserWith(around, undefined, free);
    const send = mouse(line, vivaldi);
    await send('mouseMoved', 150, 120);
    isStuck = true;
    await send('mouseMoved', 500, 20);
    assert.equal(got.at(-1), 'page mouseMoved 500,20');
  });

  test(
    `${nameOf(vivaldi)}: a frame that is stuck when the mouse comes holds up no click beside it`,
    LIMIT,
    async () => {
      const { line, got } = browserWith(around, undefined, async (child) => {
        if (child !== null) await new Promise(() => {});
      });
      const send = mouse(line, vivaldi);
      void send('mouseMoved', 150, 120);
      const start = performance.now();
      await click(send, 500, 20);
      assert.deepEqual(got.slice(-2), ['page mousePressed 500,20', 'page mouseReleased 500,20']);
      // Vivaldi keeps the others waiting for a second when a page is busy.
      assert.ok(performance.now() - start < 2_000);
    },
  );

  // As a real mouse does it, and as people move what is in a frame along a line.
  test(`${nameOf(vivaldi)}: what begins in a frame stays there until the button is up`, async () => {
    const { line, got } = browserWith(around);
    const send = mouse(line, vivaldi);
    await send('mouseMoved', 150, 120);
    await send('mousePressed', 150, 120, 1);
    got.length = 0;
    await send('mouseMoved', 90, 110, 1);
    await send('mouseReleased', 90, 110);
    assert.deepEqual(got.splice(0), ['inner mouseMoved -10,10', 'inner mouseReleased -10,10']);
    await send('mouseMoved', 90, 110);
    assert.deepEqual(got, ['inner mouseMoved -10,10', 'page mouseMoved 90,110']);
  });
}

test('with Shift held the page hears all the same that the mouse comes over a frame', async () => {
  const { line, got } = browserWith(around);
  await mouse(line, false)('mouseMoved', 150, 120, 0, 8);
  assert.deepEqual(got, ['page mouseMoved 99.5,120', 'page mouseMoved 150,120']);
});

test('Chrome: which frame gets a click is for the browser to find', async () => {
  const { line, got } = browserWith(around);
  await click(mouse(line, false), 150, 120);
  assert.deepEqual(got, [
    'page mouseMoved 99.5,120',
    'page mouseMoved 150,120',
    'page mousePressed 150,120',
    'page mouseReleased 150,120',
  ]);
});

test('Vivaldi: something lies over the frame since the mouse came: it gets the click', async () => {
  let isCovered = false;
  const { line, got } = browserWith(around);
  const cdp = line.cdp.bind(line);
  line.cdp = (method, params, child) =>
    cdp(method, isCovered && method === 'DOM.getNodeForLocation' ? { x: 0, y: 0 } : (params ?? {}), child);
  const send = mouse(line, true);
  await send('mouseMoved', 150, 120);
  // It appears while the press waits for a slow frame.
  line.inEveryFrame = async () => {
    await new Promise((next) => setTimeout(next, 5));
    isCovered = true;
    return [];
  };
  await send('mousePressed', 150, 120, 1);
  await send('mouseReleased', 150, 120);
  assert.deepEqual(got.slice(-2), ['page mousePressed 150,120', 'page mouseReleased 150,120']);
});

for (const [what, isSlow, wanted] of [
  [
    'looking for its frame takes longer than its turn, and something lies over the frame by then: that gets it',
    false,
    'page',
  ],
  // With each look its turn is over, on a very busy computer.
  ['looking for its frame takes longer than its turn each time: the click goes out', true, 'inner'],
] as const)
  void test(`Vivaldi: ${what}`, { concurrency: true, timeout: 10_000 }, async () => {
    const { line, got } = browserWith(around);
    const cdp = line.cdp.bind(line);
    let looks = 0;
    line.cdp = async (method, params, child) => {
      if (method !== 'DOM.getNodeForLocation') return cdp(method, params, child);
      const isCovered = !isSlow && looks > 0;
      if (isSlow || looks++ === 0) await new Promise((next) => setTimeout(next, 2_100));
      return cdp(method, isCovered ? { x: 0, y: 0 } : params, child);
    };
    const send = mouse(line, true);
    await Promise.all([send('mousePressed', 150, 120, 1), send('mouseReleased', 150, 120)]);
    const at = wanted === 'page' ? '150,120' : '50,20';
    assert.deepEqual(got, [`${wanted} mousePressed ${at}`, `${wanted} mouseReleased ${at}`]);
  });

test('Vivaldi: the border of a frame belongs to the page', async () => {
  const { line, got } = browserWith(around);
  const cdp = line.cdp.bind(line);
  line.cdp = async (method, params, child) => {
    if (method !== 'DOM.getBoxModel') return cdp(method, params, child);
    const quad = (by: number): number[] => [
      100 + by,
      100 + by,
      400 - by,
      100 + by,
      400 - by,
      300 - by,
      100 + by,
      300 - by,
    ];
    return { model: { content: quad(30), border: quad(0), width: 300, height: 200 } };
  };
  const send = mouse(line, true);
  await click(send, 115, 200);
  assert.deepEqual(got.splice(0), [
    'page mouseMoved 115,200',
    'page mousePressed 115,200',
    'page mouseReleased 115,200',
  ]);
  // There the page hears that the mouse comes over the frame.
  await send('mouseMoved', 150, 200);
  assert.deepEqual(got, ['page mouseMoved 129,200', 'inner mouseMoved 20,70']);
});

test('Vivaldi: a wheel is for the browser, which scrolls the page around where the frame cannot', async () => {
  const { line, got } = browserWith(around);
  const send = mouse(line, true);
  await send('mouseMoved', 150, 120);
  got.length = 0;
  await send('mouseWheel', 150, 120);
  assert.deepEqual(got, ['page mouseWheel 150,120']);
});

test('after a drag that ended in a frame, that one hears that the mouse leaves', async () => {
  for (const vivaldi of BOTH) {
    const { line, got } = browserWith(around);
    const send = mouse(line, vivaldi);
    await send('mouseMoved', 500, 20);
    await send('mousePressed', 500, 20, 1);
    await send('mouseMoved', 150, 120, 1);
    await send('mouseReleased', 150, 120);
    got.length = 0;
    await send('mouseMoved', 500, 20);
    assert.deepEqual(got, ['inner mouseMoved 400,-80', 'page mouseMoved 500,20'], nameOf(vivaldi));
  }
});
