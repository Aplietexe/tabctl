// What happens to each text of a page before it goes into the short view.
import type { Clean } from '../shared/answer.ts';
import type { Reads } from './snapshot.ts';

// Characters that show nothing, or turn the direction of what follows, can carry hidden text. The two joiners stay:
// emoji and some scripts need them.
const NOTHING = /[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff\u00ad\u{e0000}-\u{e007f}]/gu;

export const visible = (text: string): string => text.replace(NOTHING, '');

/** One line without control characters. */
export const plain = (text: string): string =>
  visible(text)
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim();

/** page/hidden.ts reports only texts of at least this length. */
const SHORTEST = 25;

/**
 * Takes passwords out and marks what people cannot see. A hidden text can be a part of a longer one. Each place is
 * looked up by its first 25 characters, so that the work does not grow with the number of hidden texts.
 */
export function reader(clean: Clean, hidden: readonly string[]): Reads {
  const tidy = (text: string) => plain(clean(text));
  const texts = new Set(hidden.map(tidy).filter((text) => text.length >= SHORTEST));
  if (!texts.size) return tidy;
  /** How long the texts are that start like this, the longest first. */
  const lengths = new Map<string, readonly number[]>();
  for (const text of texts) {
    const start = text.slice(0, SHORTEST);
    const known = lengths.get(start) ?? [];
    if (!known.includes(text.length))
      lengths.set(
        start,
        [...known, text.length].toSorted((a, b) => b - a),
      );
  }
  return (raw) => {
    const text = tidy(raw);
    let marked = '';
    let from = 0;
    for (let at = 0; at + SHORTEST <= text.length; at++) {
      const length = lengths.get(text.slice(at, at + SHORTEST))?.find((n) => texts.has(text.slice(at, at + n)));
      if (length === undefined) continue;
      marked += `${text.slice(from, at)}(not visible to people: ${text.slice(at, at + length)})`;
      from = at + length;
      at = from - 1;
    }
    return marked + text.slice(from);
  };
}

/** Between two characters that no text of a page has any more by now, so that a page cannot make one up. */
export const reference = (ref: string): string => `\u0001${ref}\u0002`;
// oxlint-disable-next-line no-control-regex -- see above
export const REFERENCE = /\u0001([^\u0002]*)\u0002/g;

export const escaped = (text: string): string => text.replace(/["\\]/g, '\\$&');
