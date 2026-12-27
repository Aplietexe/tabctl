// What a script gives to be typed can be a password, and whether it is one is only known once it stands in its field. When
// that fails, Playwright's error and the line of the script say it whole. So of all such texts only the length is said.
import { hidden } from '../../shared/secrets.ts';
import { spelling, visible } from '../../shared/spelling.ts';
import { kindOf } from '../relay/inside.ts';
import type { Call } from './membrane.ts';

/** The text that a call types. A name of a key is none, but whatever else `press` is given can be meant as one. */
export function typedIn({ real, name, given }: Call): string | undefined {
  if (!/^(fill|type|pressSequentially|insertText|press|down|up|accept)$/.test(name)) return undefined;
  const text = given[/^(Page|Frame)$/.test(kindOf(real) ?? '') ? 1 : 0];
  return typeof text === 'string' && text !== '' ? text : undefined;
}

/** Playwright says it in quotes, once for each time that it tried. */
export function withoutTyped(error: unknown, { name }: Call, text: string): unknown {
  if (!(error instanceof Error)) return error;
  const isPress = /^(press|down|up)$/.test(name);
  if (isPress && !error.message.includes('Unknown key')) return error;
  const clean = (words: string): string =>
    (isPress ? [text, ...text.split('+')] : [text]).reduce(
      (left, one) => left.replaceAll(`"${one}"`, () => `"${hidden(one.length)}"`),
      words,
    );
  const { message, stack } = error;
  error.message = clean(message);
  if (stack !== undefined) error.stack = clean(stack);
  if ('log' in error) delete error.log;
  return error;
}

/** Playwright says of an element what is in its HTML, all in one line and with quotes as they are. */
export function withoutValues(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const clean = (words: string): string =>
    words.replace(/(<[\w-]+ .*?\bvalue=).*/g, '$1(held back: the page did not answer)');
  const { message, stack } = error;
  error.message = clean(message);
  if (stack !== undefined) error.stack = clean(stack);
  if ('log' in error) delete error.log;
  return error;
}

const TYPES = /\.(?:fill|type|pressSequentially|insertText)\(/g;
const LITERAL = /(["'])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\.|[^\\`])*`/g;
const PIECE = new RegExp(`${LITERAL.source}|[^]`, 'g');
/** From this length on it is no word that the line can have for another reason. */
const LONG = 8;

/** What each call in a script gives to be typed, as it is written there. */
function* given(script: string): Iterable<string> {
  for (const { index, 0: call } of script.matchAll(TYPES)) {
    const all = [''];
    let depth = 0;
    for (const [piece] of script.slice(index + call.length).matchAll(PIECE)) {
      if (/^[)\]}]$/.test(piece) && --depth < 0) break;
      if (/^[([{]$/.test(piece)) depth++;
      if (piece === ',' && depth === 0) all.push('');
      else all[all.length - 1] += piece;
    }
    const [first = '', second = ''] = all.map((one) => one.trim());
    // After where to type it, unless what follows are the options.
    yield second === '' || second.startsWith('{') ? first : second;
  }
}

const hideIn = (literal: string): string => {
  const length = literal.slice(1, -1).replace(/\\(.)/g, '$1').length;
  return length === 0 ? literal : literal.charAt(0) + hidden(length) + literal.charAt(0);
};

/** Without what was typed, and without what the script gives to be typed in calls that were not made yet. */
export function lineWithout(line: string, typed: ReadonlySet<string>, script = line): string {
  let left = line;
  for (const one of given(script)) {
    for (const [literal] of one.matchAll(LITERAL)) left = left.replaceAll(literal, () => hideIn(literal));
    // And by a name, which has it somewhere else.
    for (const [name] of one.replace(LITERAL, ' ').matchAll(/[A-Za-z_$][\w$]*/g)) {
      const after = `(?<=(?<![\\w$])${RegExp.escape(name)}\\s*[:=]\\s*)`;
      left = left.replace(new RegExp(after + LITERAL.source, 'g'), (literal) =>
        literal.startsWith('(hidden, ', 1) ? literal : hideIn(literal),
      );
    }
  }
  for (const text of typed) {
    if (visible(text) === '') continue;
    left = left.replace(spelling(text), (found: string, at: number) => {
      const isWhole = /["'`]\s*$/.test(left.slice(0, at)) && /^\s*["'`]/.test(left.slice(at + found.length));
      return isWhole || visible(text).length >= LONG ? hidden(text.length) : found;
    });
  }
  return left;
}
