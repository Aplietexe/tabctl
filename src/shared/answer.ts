// The one way out for text. What agents read is made here and nowhere else.
//
// An answer has two kinds of parts. A `line` is tabctl speaking: it is marked, and it is made only with the template
// line`…`, which takes no plain string. A `text` is what a script returned or a page shows: it is never marked.
// Nothing is turned into text before write(), because passwords have to be taken out before anything is cut.
import { randomInt } from 'node:crypto';
import { withoutLogin } from './login-in-address.ts';
import type { JobId, TabId } from './names.ts';
import type { Answer, Part } from './wire.ts';

export type Clean = (text: string) => string;

export class PageText {
  readonly #text: string;
  readonly #longest: number;
  readonly #offset: number;
  constructor(text: string, longest = 300, offset = 0) {
    this.#text = text;
    this.#longest = longest;
    this.#offset = offset;
  }
  written(clean: Clean): string {
    const text = oneLine(clean(this.#text));
    if (text.length <= this.#longest) return quoted(text);
    // Measure the prefix separately. Only the text cleaned as a whole can be shown.
    const at = this.#offset ? oneLine(clean(this.#text.slice(0, this.#offset))).length : 0;
    const from = Math.min(text.length - this.#longest + 1, at - Math.floor(this.#longest / 2));
    const excerpt = from > 0 ? `…${endOf(text, text.length - from)}` : text;
    return `${quoted(startOf(excerpt, this.#longest))} (cut short, ${text.length} characters in all)`;
  }
}

export class Address {
  readonly #url: string;
  readonly #brief: boolean;
  constructor(url: string, form?: 'brief') {
    this.#brief = form === 'brief';
    this.#url = withoutLogin(url);
  }
  written(clean: Clean): string {
    if (!URL.canParse(this.#url)) return new PageText(this.#url).written(clean);
    // data: and other addresses without a host may keep their spaces. What `clean` puts in has some too.
    let url = clean(new URL(this.#url).href.replace(/\s/g, '%20')).replace(/\s/g, '-');
    if (this.#brief)
      url = url.replace(
        /^([^?#]*\?)([^#]+)/,
        (_, start: string, query: string) => start + query.replace(/=[^&]{81,}/g, '=…'),
      );
    return url.length <= 2000 ? url : `${url.slice(0, 2000)} (cut short, ${url.length} characters in all)`;
  }
}

export class Word {
  readonly #word: string;
  readonly #longest: number;
  constructor(word: string, longest: number) {
    this.#word = word;
    this.#longest = longest;
  }
  written(clean: Clean): string {
    const word = clean(this.#word).replaceAll(' ', '-');
    if (!/^[\x21-\x7e]+$/.test(word)) return new PageText(this.#word, this.#longest).written(clean);
    return word.length > this.#longest ? `${word.slice(0, this.#longest)}…` : word;
  }
}

/** What is useless when cut or changed: the address of an app, a file. In quotes and whole. */
export class Exact {
  readonly #text: string;
  constructor(text: string) {
    this.#text = text;
  }
  written(clean: Clean): string {
    const text = clean(this.#text);
    return /["\p{C}\p{Zl}\p{Zp}]|\\$/u.test(text) ? quoted(text) : `"${text}"`;
  }
}

export class Typed {
  readonly #command: string;
  constructor(command: string) {
    this.#command = command;
  }
  written(clean: Clean): string {
    return oneLine(clean(this.#command));
  }
}

export class Name {
  readonly #name: string;
  private constructor(name: string) {
    this.#name = oneLine(name);
  }
  static browser(at: string): Name {
    return new Name(at);
  }
  static tab(at: string, tab: TabId): Name {
    return new Name(`${at}:${tab}`);
  }
  static job(at: string, job: JobId, had?: number): Name {
    return new Name(`${at}/job-${job}${had === undefined ? '' : `@${had}`}`);
  }
  written(): string {
    return this.#name;
  }
}

export class Span {
  readonly #ms: number;
  constructor(ms: number) {
    this.#ms = ms;
  }
  written(): string {
    const units = [
      [86_400_000, 'day'],
      [3_600_000, 'hour'],
      [60_000, 'minute'],
    ] as const;
    const [size, unit] = units.find(([length]) => this.#ms >= 1.5 * length) ?? ([1000, 'second'] as const);
    const count = Math.round(this.#ms / size);
    return `${count} ${unit}${count === 1 ? '' : 's'}`;
  }
}

export type Hole = PageText | Address | Word | Exact | Typed | Name | Span | Said | number;

export class Said {
  readonly #words: readonly string[];
  readonly #holes: readonly (Hole | string)[];
  constructor(words: TemplateStringsArray, holes: readonly (Hole | string)[]) {
    this.#words = words;
    this.#holes = holes;
  }
  written(clean: Clean): string {
    const said = this.#holes.map((hole) => (typeof hole === 'object' ? hole.written(clean) : String(hole)));
    return this.#words.map((words, i) => words + (said[i] ?? '')).join('');
  }
}

/** A text only if the compiler knows it word for word. `string`, and patterns such as `a${string}`, become never. */
type Literal<T> = T extends string ? (Record<never, never> extends Record<T, 1> ? never : T) : T;

export function line<const H extends readonly (Hole | string)[]>(
  words: TemplateStringsArray,
  ...holes: { [K in keyof H]: Literal<H[K]> } & H
): Said {
  return new Said(words, holes);
}

export function listed(all: readonly Said[], most: number): Said {
  const [first, ...others] = all.slice(0, most);
  if (!first) return line`none`;
  const shown = others.reduce((sofar, next) => line`${sofar}, ${next}`, first);
  return all.length > most ? line`${shown} and ${all.length - most} more` : shown;
}

/** `a`, `a and b`, `a, b and c`. */
export function together(all: readonly Said[]): Said {
  const last = all.at(-1);
  if (!last) return line`none`;
  return all.length === 1 ? last : line`${listed(all.slice(0, -1), all.length)} and ${last}`;
}

export class Shown {
  readonly #text: string;
  constructor(text: string) {
    this.#text = text;
  }
  written(clean: Clean): string {
    return clean(this.#text);
  }
}

export type Draft = Said | Shown;

export function write(drafts: readonly Draft[], clean: Clean): readonly Part[] {
  return drafts.map((draft) =>
    draft instanceof Said ? { line: draft.written(clean) } : { text: draft.written(clean) },
  );
}

/** The same part in other words, such as a path in place of another. Nobody else makes a line by hand. */
export const changed = (part: Part, change: (words: string) => string): Part =>
  'line' in part ? { line: change(part.line) } : { text: change(part.text) };

export type Mark = string & { readonly __mark: never };

/** Made up for each answer, so that no page can know it. */
export function newMark(): Mark {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  const made = Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join('');
  return `[tabctl ${made}]` as Mark;
}

/** Whatever JavaScript, Python, a terminal or an editor takes for the end of a line. */
// oxlint-disable-next-line no-control-regex -- three of them are control characters
export const LINE_BREAK = /\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/;

export function render(answer: Pick<Answer, 'parts'>, mark: Mark): string {
  return answer.parts
    .map((part) =>
      'line' in part
        ? part.line
            .split(LINE_BREAK)
            .map((words) => `${mark} ${words}`)
            .join('\n')
        : part.text.replaceAll(mark, '[not tabctl]'),
    )
    .join('\n');
}

function oneLine(text: string): string {
  return text.replace(/[\s\p{C}]+/gu, ' ').trim();
}

function quoted(text: string): string {
  return JSON.stringify(text).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (odd) =>
    odd.replace(/[^]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`),
  );
}

/** Not between the two halves of one character. */
export function startOf(text: string, length: number): string {
  return text.slice(0, length).replace(/[\ud800-\udbff]$/, '');
}
export function endOf(text: string, length: number): string {
  return length <= 0 ? '' : text.slice(-length).replace(/^[\udc00-\udfff]/, '');
}
