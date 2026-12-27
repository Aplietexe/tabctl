// Finds a text in all the ways it can be written: as it is, inside JSON (also JSON in JSON), in an address, in HTML, and
// as Playwright shows it, with several spaces as one. Each character may be written in its own way.
// Every repetition has a limit, here for three encodings on top of each other. Without one, a page of 20,000 backslashes
// takes minutes.

const hex = (code: number, digits: number) =>
  code
    .toString(16)
    .padStart(digits, '0')
    .replace(/[a-f]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);

const NAMED: ReadonlyMap<string, string> = new Map([
  ['&', 'amp'],
  ['<', 'lt'],
  ['>', 'gt'],
  ['"', 'quot'],
  ["'", 'apos'],
]);

/** Encoded again, each \ becomes two and % becomes %25. */
const SLASHES = String.raw`\\{1,8}`;
const PERCENT = '%(?:25){0,3}';
const AND = '&(?:amp;){0,3}';

function character(char: string): string {
  const units = Array.from({ length: char.length }, (_, i) => `${SLASHES}u${hex(char.charCodeAt(i), 4)}`).join('');
  const bytes = [...new TextEncoder().encode(char)].map((byte) => `${PERCENT}${hex(byte, 2)}`).join('');
  const code = char.codePointAt(0) ?? 0;
  const name = NAMED.get(char);
  const forms = [
    /[\p{L}\p{N}]/u.test(char) ? RegExp.escape(char) : `(?:${SLASHES})?${RegExp.escape(char)}`,
    units,
    bytes,
    `${AND}#(?:0{0,4}${code}|[xX]0{0,4}${hex(code, 1)});`,
  ];
  if (name) forms.push(`${AND}${name};`);
  return `(?:${forms.join('|')})`;
}

const SPACE = [
  String.raw`\s`,
  String.raw`${SLASHES}(?:[nrtfv]|u(?:0020|00[aA]0|000[9aAbBcCdD]))`,
  `${PERCENT}(?:20|09|0[aAdD]|[cC]2${PERCENT}[aA]0)`,
  `${AND}(?:nbsp|#160|#32|#10|#13|#9);`,
].join('|');

/** Not in the middle of a word. The letters and digits of %20 or \n are no word. */
const START = String.raw`(?:(?<![\p{L}\p{N}])|(?<=%[\da-fA-F]{2}|\\[nrtf]|\\u[\da-fA-F]{4}))`;
const END = String.raw`(?![\p{L}\p{N}])`;

/** What a person sees of it. Playwright's view leaves out these two characters, which show nothing. */
export const visible = (text: string): string => text.replace(/[\u200b\u00ad]/g, '').trim();

export function spelling(text: string, alone = false): RegExp {
  const inner = text.replace(/^[\s\u200b\u00ad]+|[\s\u200b\u00ad]+$/g, '');
  const pieces = inner.match(/[\s\u200b\u00ad]+|\\+|[^]/gu) ?? [];
  const nothing = `${character('\u200b')}|${character('\u00ad')}`;
  const pattern = pieces
    .map((piece) => {
      if (/^[\u200b\u00ad]+$/.test(piece)) return `(?:${nothing}){0,${piece.length}}`;
      // With one of those between two spaces, they are one space in Playwright's view.
      if (/^[\s\u200b\u00ad]/.test(piece)) return `(?:(?:${SPACE}|${nothing})+|(?:\\+|${nothing}){1,${piece.length}})`;
      if (piece.startsWith('\\')) return `(?:\\\\|${PERCENT}5[cC]|&#92;){${piece.length},${piece.length * 8}}`;
      return character(piece);
    })
    .join('');
  return new RegExp(alone ? `${START}${pattern}${END}` : pattern, 'gu');
}
