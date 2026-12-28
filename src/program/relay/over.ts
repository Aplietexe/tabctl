// Which frame the mouse is over.
//
// When a real mouse comes over a frame of another site, the page around it hears that. When it leaves, the frame does.
// Browsers tell them only of the real one, so they are told here. What begins with a press in such a frame stays with it
// until the button is up, wherever the mouse is by then. Browsers do that only for the real one too.
//
// In Vivaldi all that the mouse does goes to the frame directly. Given to the page, it is for the browser to find the
// frame, and while a tab opens or closes in the same window Vivaldi hands up to a third of it to the page around the frame
// and reports that all went well. A click was lost that way. (test/system/browser-side/over.test.ts)
import { beside } from '../../page/beside.ts';
import type { Json, JsonObject } from '../../shared/channel.ts';
import { objectIn } from '../messages.ts';
import { within } from '../within.ts';
import type { Line } from './line.ts';
import type { Child } from './worlds.ts';

export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Place extends Point {
  readonly child: Child;
}
interface Size {
  readonly width: number;
  readonly height: number;
  readonly scrolled: Point;
  /** Pixels of the screen for one of the page. */
  readonly scale: number;
}
/** Nine numbers, line by line. They bring a point from one plane into another, also with perspective. */
type Matrix = readonly [number, number, number, number, number, number, number, number, number];
/** Where a frame lies in the page around it. It can be turned, and have another size. */
export interface Box {
  readonly into: Matrix;
  readonly outOf: Matrix;
  readonly width: number;
  readonly height: number;
}
/** The page first, then each frame of another site that is there. The last gets what the mouse does. */
export type Way = readonly [Around, ...Around[]];
export interface Around extends Place {
  /** The next one, as it lies in this one. */
  readonly inner?: { readonly box: Box; readonly around: Size; readonly node: number };
}

/** Its corners, around from the one at the left and top. */
type Quad = readonly [number, number, number, number, number, number, number, number];
/** What a page says of a frame in it. */
export interface Model {
  readonly content: Quad;
  readonly border: Quad;
  /** With its border, before it is turned or made larger. */
  readonly width: number;
  readonly height: number;
}

/** Browsers put a frame that is not turned and as large as it says on a whole pixel of the screen. */
export function boxOf({ content, border, ...whole }: Model, scale: number): Box {
  const [left, top, rightX, rightY, lowX, lowY, downX, downY] = content;
  const intoWhole = back(stretched(border, whole.width, whole.height));
  const [from, to] = [through(intoWhole, { x: left, y: top }), through(intoWhole, { x: lowX, y: lowY })];
  const [width, height] = [to.x - from.x, to.y - from.y];
  const isUpright = rightY === top && downX === left;
  // They round its size.
  const isAsLarge = Math.abs(rightX - left - width) < 0.51 && Math.abs(downY - top - height) < 0.51;
  const [x, y] = [left, top].map((at) => Math.round(at * scale) / scale) as [number, number];
  const outOf: Matrix = isUpright && isAsLarge ? [1, 0, x, 0, 1, y, 0, 0, 1] : stretched(content, width, height);
  return { into: back(outOf), outOf, width, height };
}

/** Brings a rectangle of this size to these corners. (Heckbert, Fundamentals of Texture Mapping, 1989, section 2.2.3) */
function stretched([x0, y0, x1, y1, x2, y2, x3, y3]: Quad, width: number, height: number): Matrix {
  const [ax, ay, bx, by] = [x1 - x2, y1 - y2, x3 - x2, y3 - y2];
  const [cx, cy] = [x0 - x1 + x2 - x3, y0 - y1 + y2 - y3];
  const area = ax * by - bx * ay;
  const [g, h] = [(cx * by - bx * cy) / area, (ax * cy - cx * ay) / area];
  const right = [x1 - x0 + g * x1, y1 - y0 + g * y1, g].map((one) => one / width) as [number, number, number];
  const down = [x3 - x0 + h * x3, y3 - y0 + h * y3, h].map((one) => one / height) as [number, number, number];
  return [right[0], down[0], x0, right[1], down[1], y0, right[2], down[2], 1];
}
/** The way back. How large the numbers are does not matter, only how they are to each other. */
const back = ([a, b, c, d, e, f, g, h, i]: Matrix): Matrix => [
  e * i - f * h,
  c * h - b * i,
  b * f - c * e,
  f * g - d * i,
  a * i - c * g,
  c * d - a * f,
  d * h - e * g,
  b * g - a * h,
  a * e - b * d,
];
/** Without what is only an error of the calculation, or a point right at the corner would be outside. */
const exact = (at: number): number => Math.round(at * 1e6) / 1e6 + 0;
function through([a, b, c, d, e, f, g, h, i]: Matrix, { x, y }: Point): Point {
  const far = g * x + h * y + i;
  return { x: exact((a * x + b * y + c) / far), y: exact((d * x + e * y + f) / far) };
}

export const intoFrame = (box: Box, at: Point): Point => through(box.into, at);
const isInside = ({ width, height }: Pick<Box, 'width' | 'height'>, { x, y }: Point): boolean =>
  x >= 0 && y >= 0 && x < width && y < height;

/**
 * In pixels of the screen. The most that touches a frame, with a border and without. One that is seen from the side is for
 * the browser almost as large as for the page: with `rotateY(45deg)` 0.5 to 0.9 of them, and 0.99.
 */
const TOUCHES = [1, 0.9, 0.5, 0.25];

/** Right outside of each side of the frame, as near to the point as it goes, first those that are farther out. */
export function edges(box: Box, at: Point, scale: number): readonly Point[] {
  const { x, y } = intoFrame(box, at);
  const { width, height } = box;
  const sides = [
    [{ x: 0, y }, -1, 0],
    [{ x, y: 0 }, 0, -1],
    [{ x: width, y }, 1, 0],
    [{ x, y: height }, 0, 1],
  ] as const;
  return sides.flatMap(([side, right, down]) => {
    const here = through(box.outOf, side);
    const there = through(box.outOf, { x: side.x + right, y: side.y + down });
    const [dx, dy] = [there.x - here.x, there.y - here.y];
    const far = Math.hypot(dx, dy) * scale;
    return TOUCHES.map((by) => ({ x: exact(here.x + (dx * by) / far), y: exact(here.y + (dy * by) / far) }));
  });
}

/** Where it is for the frame at the end of the way, also when the mouse has left that. */
export function along(way: Way, at: Point): Place {
  const place = way.reduce<Point>((here, { inner }) => (inner ? intoFrame(inner.box, here) : here), at);
  return { child: way.at(-1)?.child ?? null, ...place };
}

/** The same frames, where they are by now. */
export async function nowOf(line: Line, way: Way): Promise<Way> {
  const look = async (one: Around): Promise<Around> => {
    if (!one.inner) return one;
    const { node } = one.inner;
    const around = await sizeOf(line, one.child);
    return { ...one, inner: { node, around, box: boxOf(await modelOf(line, one.child, node), around.scale) } };
  };
  return (await Promise.all(way.map(look)).catch(() => way)) as unknown as Way;
}

const SIZE = '[innerWidth, innerHeight, scrollX, scrollY, devicePixelRatio]';

/** A stuck frame gets no more questions. A slow one can take this long for a single answer, even before
 * we get to the frame inside it. */
const ANSWER_MS = 3_000;
async function look(line: Line, child: Child, method: string, params: JsonObject): Promise<JsonObject> {
  const reply = await within(ANSWER_MS, line.cdp(method, params, child));
  if (!reply) throw Error('The frame did not answer.');
  return reply;
}

async function ask(line: Line, child: Child, expression: string): Promise<JsonObject> {
  const contextId = line.ownWorld(child);
  if (contextId === undefined) throw Error('It is not known yet.');
  return objectIn(
    await look(line, child, 'Runtime.evaluate', { contextId, expression, returnByValue: true }),
    'result',
  );
}

async function sizeOf(line: Line, child: Child): Promise<Size> {
  const [width = 0, height = 0, x = 0, y = 0, scale = 1] = numbersIn(await ask(line, child, SIZE), 'value');
  return { width, height, scrolled: { x, y }, scale };
}

async function modelOf(line: Line, child: Child, node: number): Promise<Model> {
  const said = objectIn(await look(line, child, 'DOM.getBoxModel', { backendNodeId: node }), 'model');
  const [content, border] = ['content', 'border'].map((name) => numbersIn(said, name) as unknown as Quad);
  if (!content || !border) throw Error('A frame without corners.');
  return { content, border, width: Number(said['width']), height: Number(said['height']) };
}

const numbersIn = (from: JsonObject, name: string): readonly number[] => {
  const list: Json | undefined = from[name];
  if (!Array.isArray(list) || !list.every((one) => typeof one === 'number')) throw Error(`No numbers in ${name}.`);
  return list;
};

/** What lies on top at this point: a frame of another site, or undefined. */
async function frameAt(
  line: Line,
  { child, x, y }: Place,
  { scrolled }: Size,
): Promise<{ readonly node: number; readonly child: string } | undefined> {
  const at = { x: Math.floor(x + scrolled.x), y: Math.floor(y + scrolled.y) };
  const { backendNodeId = null } = await look(line, child, 'DOM.getNodeForLocation', at);
  const { node = null } = await look(line, child, 'DOM.describeNode', { backendNodeId });
  const { frameId } = objectIn({ node }, 'node');
  // a document says its own frame
  const inner = typeof frameId === 'string' ? line.childOf(frameId) : undefined;
  if (typeof backendNodeId !== 'number' || inner === undefined || inner === null || inner === child) return undefined;
  return { node: backendNodeId, child: inner };
}

/**
 * Fails if that cannot be found, such as when the page is on its way to another one. The frame at the end is not asked
 * anything: it can be stuck, and on a busy computer each question more takes long.
 */
export async function wayTo(line: Line, at: Point): Promise<Way> {
  const way: Around[] = [];
  let here: Place = { child: null, ...at };
  while (line.hasFramesIn(here.child)) {
    const around = await sizeOf(line, here.child);
    const frame = await frameAt(line, here, around).catch(() => undefined);
    if (!frame) break;
    const box = boxOf(await modelOf(line, here.child, frame.node), around.scale);
    const place = intoFrame(box, here);
    // Its border and its padding belong to the page around it.
    if (!isInside(box, place)) break;
    way.push({ ...here, inner: { box, around, node: frame.node } });
    here = { child: frame.child, ...place };
  }
  return [...way, here] as unknown as Way;
}

/**
 * Who else hears of the way from one place to the next: the frames that the mouse leaves, and what is around those it comes
 * into. No frame that it leaves is asked here, because one that is stuck would hold up a click in another.
 */
export async function passed(line: Line, before: Way, now: Way): Promise<readonly Place[]> {
  const parts = before.findIndex(({ child }, i) => child !== now[i]?.child);
  const common = parts === -1 ? before.length : parts;
  let at: Point = now[common - 1] ?? now[0];
  const leaves = before.slice(common).map(({ child }, i) => {
    const box = before[common - 1 + i]?.inner?.box;
    const there = box ? intoFrame(box, at) : at;
    // The page can have been scrolled, or something can lie over the frame now.
    at = box && isInside(box, there) ? { x: -1, y: there.y } : there;
    return { child, ...at };
  });
  const comes = await Promise.all(now.slice(common - 1).map((around) => edgeIn(line, around).catch(() => undefined)));
  return [...leaves, ...comes.filter((one) => one !== undefined)];
}

/** Where the page around a frame hears that the mouse comes over it. Undefined if it can nowhere. */
async function edgeIn(line: Line, { child, x, y, inner }: Around): Promise<Place | undefined> {
  if (!inner) return undefined;
  const { box, around } = inner;
  let points = edges(box, { x, y }, around.scale).filter((edge) => isInside(around, edge));
  while (points.length > 0) {
    const given = [{ x, y }, points].map((one) => JSON.stringify(one)).join();
    const { value } = await ask(line, child, `(${String(beside)})(${given})`);
    const edge = typeof value === 'number' ? points[value] : undefined;
    if (!edge) return undefined;
    // To the page it is this frame there, and to the browser it can be another one of another site.
    const other = await frameAt(line, { child, ...edge }, around).catch(() => undefined);
    if (!other || other.node === inner.node) return { child, ...edge };
    points = points.slice(points.indexOf(edge) + 1);
  }
  return undefined;
}
