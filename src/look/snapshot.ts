// Reads the text that Playwright 1.66.1 gives for a page: ariaSnapshot({ mode: 'ai' }). One element on each line, two
// spaces deeper than the one it is in:
//
//   - link "Home" [ref=e3] [cursor=pointer]:
//     - /url: /
//   - textbox "Notes" [ref=e11]: "First line second line"
//   - 'button "a: b" [disabled] [ref=e4]'
//
// Quoting is YAML's, but one element never takes more than one line.
//
// Playwright marks as clickable only the outermost of the elements with a hand as pointer, and gives a reference only to
// what is visible and not covered by something else.

/** How texts are treated on their way in, before anything can cut or join them. */
export type Reads = (text: string) => string;

export interface Element {
  readonly role: string;
  readonly name: string;
  readonly ref: string | undefined;
  readonly pointer: boolean;
  /** Such as `checked` or `checked=mixed`, in Playwright's words. */
  readonly states: readonly string[];
  readonly level: number;
  readonly url: string;
  readonly placeholder: string;
  readonly kids: readonly Node[];
}
export type Node = string | Element;

interface Open extends Omit<Element, 'kids' | 'pointer' | 'url' | 'placeholder'> {
  pointer: boolean;
  url: string;
  placeholder: string;
  readonly kids: Node[];
}

const KEY = /^([\w-]+)(?: ("(?:[^"\\]|\\.)*"))?((?: \[[^\]]*\])*)/;
const STATES = new Set(['checked', 'disabled', 'expanded', 'pressed', 'selected', 'invalid', 'required']);

export function parse(snapshot: string, reads: Reads): readonly Node[] {
  const top: Node[] = [];
  const open: Open[] = [];
  for (const line of snapshot.split('\n')) {
    const dash = line.indexOf('- ');
    if (dash < 0) continue;
    const depth = dash / 2;
    const { key, value } = split(line.slice(dash + 2));
    const parent = open[depth - 1];
    const kids = parent?.kids ?? top;
    if (key.startsWith('/')) {
      if (parent && key === '/placeholder') parent.placeholder = reads(value);
      else if (parent) parent.url = reads(value);
      continue;
    }
    const found = KEY.exec(key);
    if (!found || (found[1] === 'text' && !found[3])) {
      // Whatever else a line may be, its words are not lost.
      kids.push(reads(found ? value : key));
      continue;
    }
    const element = elementOf(found, reads);
    // <summary>: a click opens and closes its <details>, but the pointer over it is no hand.
    if (parent?.role === 'group' && !kids.length && element.role === 'generic' && element.name) element.pointer = true;
    if (value) element.kids.push(reads(value));
    kids.push(element);
    open.length = depth;
    open[depth] = element;
  }
  return top;
}

function elementOf([, role = '', name, marks = '']: RegExpExecArray, reads: Reads): Open {
  const inside = Array.from(marks.matchAll(/ \[([^\]]*)\]/g), ([, mark = '']) => mark);
  const after = (start: string) => inside.find((mark) => mark.startsWith(start))?.slice(start.length);
  return {
    role,
    name: name ? reads(unquote(name)) : '',
    ref: after('ref='),
    pointer: inside.includes('cursor=pointer'),
    states: inside.filter((mark) => STATES.has(mark.split('=', 1)[0] ?? '')),
    level: Number(after('level=') ?? 0),
    url: '',
    placeholder: '',
    kids: [],
  };
}

function split(item: string): { readonly key: string; readonly value: string } {
  const quoted = /^'((?:[^']|'')*)'/.exec(item);
  const end = quoted
    ? quoted[0].length
    : (KEY.exec(item)?.[0].length ?? /^\/\w+/.exec(item)?.[0].length ?? item.length);
  const key = quoted ? (quoted[1] ?? '').replaceAll("''", "'") : item.slice(0, end);
  const value = item.slice(end).replace(/^:\s?/, '');
  return { key, value: value.startsWith('"') ? unquote(value) : value };
}

/** As in JSON, but Playwright also writes control characters as \x85. */
function unquote(text: string): string {
  const json = text.replace(/\\(?:x([\da-f]{2})|[^])/g, (escape, code: string | undefined) =>
    code === undefined ? escape : `\\u00${code}`,
  );
  try {
    return String(JSON.parse(json));
  } catch {
    return text;
  }
}
