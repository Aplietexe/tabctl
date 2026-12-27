// The short view of a page: text that reads like Markdown. Only what can be acted on carries a reference.
//
//   # heading    [link or clickable text](e12)    button "Save" e14    textbox "Name" e5 = "Ada"    cells | of | a row
import type { Clean } from '../shared/answer.ts';
import type { PageFacts } from '../page/facts.ts';
import { isControl, nested, Shape } from './elements.ts';
import { parse } from './snapshot.ts';
import type { Element, Node } from './snapshot.ts';
import { escaped, reader, REFERENCE, reference, visible } from './words.ts';

export type Weight = 'message' | 'dialog' | 'other';

export interface Line {
  readonly text: string;
  /** Without references: they change when nothing else does. */
  readonly same: string;
  readonly refs: readonly string[];
  readonly weight: Weight;
  readonly heading: { readonly title: string; readonly ref: string | undefined } | undefined;
}
export type View = readonly Line[];

export interface Extras {
  readonly clean: Clean;
  readonly hidden: readonly string[];
  readonly values: PageFacts['values'];
}

export function view(snapshot: string, { clean, hidden, values }: Extras): View {
  const writer = new Writer(new Shape(new Map(values.map(({ ref, text }) => [ref, visible(clean(text))]))));
  writer.block(parse(snapshot, reader(clean, hidden)), 0, 'other');
  return writer.lines;
}

const BLOCKS = new Set(
  'heading paragraph list listitem table grid treegrid rowgroup row separator blockquote term definition main navigation banner contentinfo complementary region dialog alertdialog search form article tabpanel menu menubar tablist toolbar alert status log group radiogroup tree figure iframe feed caption'.split(
    ' ',
  ),
);
const SAID = new Set(['main', 'navigation', 'dialog', 'alertdialog', 'alert', 'status', 'iframe']);
const CLOSED = new Set(['dialog', 'alertdialog', 'alert', 'status', 'iframe']);
const NAMED_BY_CONTENT = new Set('heading row cell gridcell columnheader rowheader listitem caption term'.split(' '));

class Writer {
  readonly lines: Line[] = [];
  readonly #shape: Shape;
  readonly #blocks = new Map<Element, boolean>();
  constructor(shape: Shape) {
    this.#shape = shape;
  }

  #isBlock(node: Node): node is Element {
    if (typeof node === 'string') return false;
    const known = this.#blocks.get(node);
    if (known !== undefined) return known;
    // A link stays one line, whatever is in it. What opens and has parts of its own, such as a branch of a tree, does not.
    const block = isControl(node)
      ? nested(node).length > 0
      : node.role !== 'link' && (BLOCKS.has(node.role) || node.kids.some((kid) => this.#isBlock(kid)));
    this.#blocks.set(node, block);
    return block;
  }

  #put(depth: number, words: string, weight: Weight, heading?: string): void {
    const text = words.trim();
    if (!text) return;
    const refs = Array.from(text.matchAll(REFERENCE), ([, ref = '']) => ref);
    this.lines.push({
      text: '  '.repeat(depth) + text.replace(REFERENCE, '$1'),
      same: text.replace(REFERENCE, ''),
      refs,
      weight: / invalid\b/.test(text) && refs.length ? 'message' : weight,
      heading:
        heading === undefined
          ? undefined
          : { title: text.replace(/^#+ /, '').replace(REFERENCE, '$1'), ref: heading || undefined },
    });
  }

  block(nodes: readonly Node[], depth: number, weight: Weight, inItem = false): void {
    let run: Node[] = [];
    const flush = () => {
      this.#put(depth, this.#shape.row(run), weight);
      run = [];
    };
    for (const node of nodes) {
      const ownLine = this.#isBlock(node) || (!inItem && typeof node !== 'string' && isBox(node));
      if (!ownLine) run.push(node);
      else {
        flush();
        if (this.#isBlock(node)) this.#element(node, depth, weight);
        else this.#put(depth, this.#shape.inline(node), weight);
      }
    }
    flush();
  }

  #element(node: Element, depth: number, weight: Weight): void {
    const { role, name, kids } = node;
    const shape = this.#shape;
    if (isControl(node)) {
      this.#put(depth, shape.control(node), weight);
      for (const part of nested(node))
        if (this.#isBlock(part)) this.#element(part, depth + 1, weight);
        else this.#put(depth + 1, shape.inline(part), weight);
      return;
    }
    const flat = !kids.some((kid) => this.#isBlock(kid));
    if (role === 'heading') {
      const words = shape.inline(node);
      return this.#put(depth, words && `${'#'.repeat(node.level || 2)} ${words}`, weight, node.ref ?? '');
    }
    if (role === 'row' && node.kids.every((cell) => !this.#isBlock(cell)))
      return this.#put(depth, shape.cells(node), weight);
    if (role === 'listitem' && flat) return this.#put(depth, prefixed('- ', shape.inline(node)), weight);
    if (role === 'blockquote' && flat) return this.#put(depth, prefixed('> ', shape.inline(node)), weight);
    if (node.pointer && node.ref) {
      if (flat) return this.#put(depth, shape.inline(node), weight);
      this.#put(depth, `clickable ${reference(node.ref)}${name ? ` "${escaped(name)}"` : ''}:`, weight);
      return this.block(kids, depth + 1, weight);
    }
    if (role === 'listitem') return this.#item(node, depth, weight);
    this.#area(node, depth, weightOf(role) ?? weight, flat);
  }

  #item(node: Element, depth: number, weight: Weight): void {
    const at = this.lines.length;
    this.block(this.#shape.has(node, node.name) ? node.kids : [node.name, ...node.kids], depth + 1, weight, true);
    const first = this.lines[at];
    if (first)
      this.lines[at] = { ...first, text: `${'  '.repeat(depth)}- ${first.text.trimStart()}`, same: `- ${first.same}` };
  }

  #area(node: Element, depth: number, weight: Weight, flat: boolean): void {
    const { role, kids } = node;
    const name = NAMED_BY_CONTENT.has(role) && this.#shape.has(node, node.name) ? '' : node.name;
    if (CLOSED.has(role) && role !== 'iframe' && flat && !role.endsWith('dialog')) {
      const words = [name && `"${escaped(name)}"`, this.#shape.row(kids)].filter(Boolean).join(' ');
      return this.#put(depth, words && `${role}: ${words}`, weight);
    }
    const shown = name !== '' || SAID.has(role);
    const about = `${name && ` "${escaped(name)}"`}${role === 'iframe' ? ` ${placeOf(node.url)}` : ''}`;
    if (shown) this.#put(depth, `<${role}${about.trimEnd()}>`, weight);
    this.block(
      name
        ? kids.filter((kid) => typeof kid === 'string' || kid.role !== 'caption' || !this.#shape.is(kid, name))
        : kids,
      depth,
      weight,
    );
    if (shown && CLOSED.has(role)) this.#put(depth, `</${role}>`, weight);
  }
}

const isBox = (node: Element) => node.role === 'generic' && !node.pointer && node.kids.length > 0;

const weightOf = (role: string): Weight | undefined =>
  role === 'alert' || role === 'status' ? 'message' : role.endsWith('dialog') ? 'dialog' : undefined;

const prefixed = (sign: string, words: string) => words && sign + words;

const placeOf = (url: string) => (url.split(/[?#]/, 1)[0] ?? '').slice(0, 200);
