import type { Element, Node } from './snapshot.ts';
import { escaped, reference } from './words.ts';

const FIELDS = new Set(
  'textbox searchbox combobox listbox spinbutton slider checkbox radio switch menuitemcheckbox menuitemradio'.split(
    ' ',
  ),
);
const PRESSED = new Set('button tab menuitem option treeitem'.split(' '));

const isField = (node: Element) => FIELDS.has(node.role);
export const isControl = (node: Element): boolean => isField(node) || PRESSED.has(node.role);
const isLink = (node: Element) => node.role === 'link' || (node.pointer && node.ref !== undefined);
const acts = (node: Element) => isControl(node) || isLink(node);

const isChoice = (node: Node, field: Element) =>
  typeof node !== 'string' && node.role === 'option' && !node.ref && !node.kids.length && isField(field);

export function nested(node: Element): readonly Element[] {
  return node.kids.flatMap((kid) => {
    if (typeof kid === 'string' || isChoice(kid, node)) return [];
    return acts(kid) ? [kid] : nested(kid);
  });
}

function pieces(node: Element): readonly string[] {
  return node.kids.flatMap((kid) => {
    if (typeof kid === 'string') return [kid];
    if (acts(kid)) return [];
    const inside = pieces(kid);
    const name = kid.role === 'img' && kid.name ? `image: ${kid.name}` : kid.name;
    return says(inside, name) ? inside : [name, ...inside];
  });
}

const OPTIONS = 20;

export class Shape {
  readonly #values: ReadonlyMap<string, string>;
  constructor(values: ReadonlyMap<string, string>) {
    this.#values = values;
  }

  inline(node: Node): string {
    if (typeof node === 'string') return node;
    if (isControl(node)) return [this.control(node), ...nested(node).map((one) => this.inline(one))].join(' ');
    if (isLink(node)) return this.clickable(node);
    const inside = this.row(node.kids);
    const states = node.states.length ? ` (${node.states.join(' ')})` : '';
    if (node.role === 'img') return [node.name && `(image: ${node.name})`, inside].filter(Boolean).join(' ');
    if (node.role === 'progressbar' || node.role === 'meter') {
      const at = this.#values.get(node.ref ?? '');
      const value = [at === undefined ? '' : JSON.stringify(at), inside].filter(Boolean).join(' ');
      return `${node.role}${node.name && ` "${escaped(node.name)}"`}${value && ` = ${value}`}`;
    }
    return `${[this.has(node, node.name) ? '' : node.name, inside].filter(Boolean).join(' ')}${states}`;
  }

  clickable(node: Element): string {
    if (!isLink(node)) return this.row(node.kids);
    const image = node.role === 'img' && node.name ? `image: ${node.name}` : node.name;
    const words = labelled(image, pieces(node)) || (node.url && `to ${node.url.slice(0, 80)}`) || 'no text';
    return this.#linked(node, words);
  }

  #linked(node: Element, words: string): string {
    const link = `[${words}]${node.ref ? `(${reference(node.ref)})` : ''}${stated(node)}`;
    return [link, ...nested(node).map((one) => this.inline(one))].join(' ');
  }

  /** A row of a table. Empty cells stay, so that the others are in their column. */
  cells(row: Element): string {
    const kids = row.pointer
      ? row.kids.filter((cell) => typeof cell === 'string' || cell.name || pieces(cell).length || !nested(cell).length)
      : row.kids;
    const cells = kids.map((cell) =>
      row.pointer && typeof cell !== 'string' ? labelled(cell.name, acts(cell) ? [] : pieces(cell)) : this.inline(cell),
    );
    while (cells.at(-1) === '') cells.pop();
    const words = cells.join(' | ').replaceAll('|  |', '| |');
    const all = [this.has(row, row.name) ? '' : row.name, words].filter(Boolean).join(' | ');
    if (row.pointer && row.ref) return this.#linked(row, all || 'no text');
    return all && row.states.length ? `${all} (${row.states.join(' ')})` : all;
  }

  row(nodes: readonly Node[]): string {
    return nodes
      .filter(
        (node, i) => typeof node !== 'string' || ![nodes[i - 1], nodes[i + 1]].some((next) => isLabel(node, next)),
      )
      .map((node) => this.inline(node))
      .filter(Boolean)
      .reduce(
        (line, words) => (!line || line.endsWith('(') || /^[,.;:!?)]/.test(words) ? line + words : `${line} ${words}`),
        '',
      );
  }

  control(node: Element): string {
    const inside = pieces(node);
    const ref = node.ref ? ` ${reference(node.ref)}` : '';
    if (!isField(node)) {
      const label = labelled(node.name, inside);
      return `${node.role}${label && ` "${escaped(label)}"`}${ref}${stated(node)}`;
    }
    const hint = node.placeholder && ` (hint: ${node.placeholder})`;
    const options = node.kids.filter((kid) => isChoice(kid, node));
    // One without a reference is not known by anything else: another box can say the same in other lines.
    const text = (node.ref && this.#values.get(node.ref)) || inside.join(' ');
    const value = text && ` = ${JSON.stringify(text)}`;
    return `${node.role}${node.name && ` "${escaped(node.name)}"`}${ref}${stated(node)}${hint}${value}${listed(options)}`;
  }

  has(node: Element, text: string): boolean {
    return says(everything(node), text);
  }
  is(node: Element, text: string): boolean {
    return joined(everything(node)) === joined([text]);
  }
}

const joined = (words: readonly string[]) => words.join('').replace(/\s/g, '');

/**
 * Is this text among the words? Spaces between them depend on the layout, so "Hel" and "lo" say "Hello". But it does not
 * begin or end inside a word: "31" and "05" do not say "10".
 */
function says(words: readonly string[], text: string): boolean {
  const wanted = joined([text]);
  const all = joined(words);
  let at = all.indexOf(wanted);
  if (at < 0 || !wanted) return at >= 0;
  const edges = new Set([0]);
  let length = 0;
  for (const word of words.flatMap((some) => some.split(/\s+/))) edges.add((length += word.length));
  const isEdge = (i: number) => edges.has(i) || !/^[\p{L}\p{N}]{2}$/u.test(all.slice(i - 1, i + 1));
  for (; at >= 0; at = all.indexOf(wanted, at + 1)) if (isEdge(at) && isEdge(at + wanted.length)) return true;
  return false;
}
const everything = (node: Element): readonly string[] =>
  node.kids.flatMap((kid) => (typeof kid === 'string' ? [kid] : [kid.name, ...everything(kid)]));

const stated = (node: Element) => node.states.map((state) => ` ${state}`).join('');

function labelled(name: string, inside: readonly string[]): string {
  const missing = inside.filter((words) => !says([name], words.replace(/^image: /, '')));
  return [name, ...missing].filter(Boolean).join(' ');
}

function isLabel(text: string, next: Node | undefined): boolean {
  if (next === undefined || typeof next === 'string' || !isField(next)) return false;
  return next.name === text || (text.length > 3 && (next.name.startsWith(text) || next.name.endsWith(text)));
}

function listed(options: readonly Node[]): string {
  const all = options.filter((option) => typeof option !== 'string');
  if (!all.length) return '';
  const shown = all.filter((option, i) => i < OPTIONS || option.states.includes('selected'));
  const names = shown.map(
    (option) => `${option.states.includes('selected') ? '*' : ''}${option.name || pieces(option).join(' ')}`,
  );
  return `: ${names.join(', ')}${all.length > shown.length ? `, … ${all.length} in all` : ''}`;
}
