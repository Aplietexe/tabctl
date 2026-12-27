// Changes one value in a JSON file of another program and leaves every other character as it is: order, spaces, comments.

interface Member {
  readonly key: string;
  readonly start: number;
  readonly value: Node;
}
interface Node {
  readonly start: number;
  readonly end: number;
  readonly members?: readonly Member[];
  readonly items?: readonly Node[];
}
export type Path = readonly string[];

export class Broken extends Error {}

class Reader {
  readonly #text: string;
  #at = 0;

  constructor(text: string) {
    this.#text = text;
  }

  whole(): Node {
    this.#skip();
    const node = this.#value();
    this.#skip();
    if (this.#at < this.#text.length) throw this.#broken();
    return node;
  }

  #broken(): Broken {
    return new Broken(`it is not JSON at line ${this.#text.slice(0, this.#at).split('\n').length}`);
  }

  #skip(): void {
    const space = /(?:[\s\uFEFF]|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y;
    space.lastIndex = this.#at;
    space.exec(this.#text);
    this.#at = space.lastIndex;
  }

  #plain(): string {
    const plain = /"(?:[^"\\\n]|\\.)*"|-?\d[\d.eE+-]*|true|false|null/y;
    plain.lastIndex = this.#at;
    const found = plain.exec(this.#text)?.[0];
    if (found === undefined) throw this.#broken();
    try {
      JSON.parse(found);
    } catch {
      throw this.#broken();
    }
    this.#at += found.length;
    return found;
  }

  #take(character: string): boolean {
    if (this.#text[this.#at] !== character) return false;
    this.#at += 1;
    return true;
  }

  #value(): Node {
    const start = this.#at;
    if (this.#take('{')) {
      const members = this.#until('}', () => this.#member());
      return { start, end: this.#at, members };
    }
    if (this.#take('[')) {
      const items = this.#until(']', () => this.#value());
      return { start, end: this.#at, items };
    }
    this.#plain();
    return { start, end: this.#at };
  }

  #member(): Member {
    const start = this.#at;
    if (this.#text[start] !== '"') throw this.#broken();
    const key = JSON.parse(this.#plain()) as string;
    this.#skip();
    if (!this.#take(':')) throw this.#broken();
    this.#skip();
    return { key, start, value: this.#value() };
  }

  #until<T>(end: string, one: () => T): readonly T[] {
    const all: T[] = [];
    for (;;) {
      this.#skip();
      if (this.#take(end)) return all;
      all.push(one());
      this.#skip();
      if (!this.#take(',') && this.#text[this.#at] !== end) throw this.#broken();
    }
  }
}

const read = (text: string): Node => new Reader(text).whole();

/** Programs take the last one when a name is there twice. */
const memberOf = (node: Node, key: string): Member | undefined => node.members?.findLast((one) => one.key === key);

function find(node: Node, path: Path): Node | undefined {
  const [key, ...rest] = path;
  if (key === undefined) return node;
  const member = memberOf(node, key);
  return member && find(member.value, rest);
}

export function valueAt(text: string, path: Path): unknown {
  const node = find(read(text), path);
  return node && plainValue(text, node);
}

function plainValue(text: string, node: Node): unknown {
  if (node.members) return Object.fromEntries(node.members.map((one) => [one.key, plainValue(text, one.value)]));
  if (node.items) return node.items.map((one) => plainValue(text, one));
  return JSON.parse(text.slice(node.start, node.end)) as unknown;
}

const replaced = (text: string, start: number, end: number, by: string): string =>
  text.slice(0, start) + by + text.slice(end);

const lineStart = (text: string, at: number): string =>
  /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', at - 1) + 1, at))?.[0] ?? '';
const lineEnd = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');
const step = (text: string): string => /\n([ \t]+)/.exec(text)?.[1] ?? '  ';

const written = (text: string, value: unknown, before: string): string =>
  JSON.stringify(value, null, step(text)).replaceAll('\n', lineEnd(text) + before);

export function set(text: string, path: Path, value: unknown): string {
  const root = read(text);
  let node = root;
  for (const [depth, key] of path.entries()) {
    if (!node.members) throw new Broken(`${path.slice(0, depth).join('.') || 'it'} has no names in it`);
    const member = memberOf(node, key);
    if (!member) {
      const missing = path.slice(depth + 1).reduceRight<unknown>((inner, name) => ({ [name]: inner }), value);
      const parts = node.members.map((one) => ({ start: one.start, end: one.value.end }));
      return insert(text, node, parts, (before) => `${JSON.stringify(key)}: ${written(text, missing, before)}`);
    }
    node = member.value;
  }
  return replaced(text, node.start, node.end, written(text, value, lineStart(text, node.start)));
}

export function add(text: string, path: Path, item: string): string {
  const list = find(read(text), path);
  if (!list) return set(text, path, [item]);
  if (!list.items) throw new Broken(`${path.join('.')} is no list`);
  if (list.items.some((one) => plainValue(text, one) === item)) return text;
  return insert(text, list, list.items, () => JSON.stringify(item));
}

function insert(
  text: string,
  into: Node,
  others: readonly { readonly start: number; readonly end: number }[],
  what: (before: string) => string,
): string {
  const last = others.at(-1);
  if (!last) {
    const outer = lineStart(text, into.start);
    const inner = outer + step(text);
    const inside = text.slice(into.start + 1, into.end - 1).trimEnd();
    const end = lineEnd(text);
    return replaced(text, into.start + 1, into.end - 1, `${inside}${end}${inner}${what(inner)}${end}${outer}`);
  }
  const ownLine = /\n[ \t]*$/.test(text.slice(0, last.start));
  const before = lineStart(text, last.start);
  const between = ownLine ? lineEnd(text) + before : ' ';
  return replaced(
    text,
    last.end,
    last.end,
    `,${between}${ownLine ? what(before) : what('').replace(/\r?\n\s*/g, ' ')}`,
  );
}

export function remove(text: string, path: Path): string {
  const parent = find(read(text), path.slice(0, -1));
  const member = parent && memberOf(parent, path.at(-1) ?? '');
  if (!parent?.members || !member) return text;
  const parts = parent.members.map((one) => ({ start: one.start, end: one.value.end }));
  return without(text, parent, parts, parent.members.indexOf(member));
}

export function removeItem(text: string, path: Path, item: string): string {
  const list = find(read(text), path);
  const at = list?.items?.findIndex((one) => plainValue(text, one) === item) ?? -1;
  return list?.items && at >= 0 ? without(text, list, list.items, at) : text;
}

function without(
  text: string,
  from: Node,
  parts: readonly { readonly start: number; readonly end: number }[],
  at: number,
): string {
  const part = parts[at];
  if (!part) return text;
  const before = parts[at - 1];
  const after = parts[at + 1];
  if (before) return replaced(text, before.end, part.end, '');
  if (after) return replaced(text, part.start, after.start, '');
  const left =
    text.slice(from.start + 1, part.start).trimEnd() + text.slice(part.end, from.end - 1).replace(/^\s*,/, '');
  return replaced(text, from.start + 1, from.end - 1, left.trim() ? left : '');
}
