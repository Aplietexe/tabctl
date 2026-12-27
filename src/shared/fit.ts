// An answer has a fixed maximum, however big the page is. What does not fit goes to a file as a whole, and the start and
// end come back. Passwords are gone by now: this gets the parts that write() made.
import { changed, endOf, Exact, line, LINE_BREAK, PageText, startOf, Word, write } from './answer.ts';
import type { Draft, Said } from './answer.ts';
import type { Part } from './wire.ts';

export const LONGEST = 20_000;
const FOR_LINES = 10_000;
const PARTS = 60;
const MARKED = '[tabctl xxxxx] \n'.length;
const GAP = 80;
const FILE = 1000;

export type Saved = { readonly path: string } | { readonly why: string; readonly job: string };

/** `save` writes a file on the agent's machine. It is called at most once. Undefined: nothing of it may be in a file. */
export async function fit(
  parts: readonly Part[],
  save: ((whole: string) => Promise<Saved> | Saved) | undefined,
): Promise<readonly Part[]> {
  const length = total(parts.map(cost));
  if (length <= LONGEST) return parts;

  const all = tidy(parts);
  const half = PARTS / 2;
  const [first, last] = all.length > PARTS ? [all.slice(0, half), all.slice(-half)] : [all, []];
  const kept = [...first, ...last];
  const lines = kept.flatMap((part) => ('line' in part ? [part.line.length] : []));
  const texts = kept.flatMap((part) => ('text' in part ? [part.text.length] : []));
  const lineLimit = share(lines, FOR_LINES - lines.length * (MARKED + GAP));
  const lineCost = total(lines.map((n) => Math.min(n, lineLimit) + MARKED + GAP));
  const textLimit = share(texts, LONGEST - FILE - lineCost - (texts.length + 1) * (MARKED + GAP));

  const tooLong = kept.filter((part) => ('line' in part ? part.line.length > lineLimit : part.text.length > textLimit));
  const [only] = tooLong;
  // One long result is alone in its file, so that other programs can read it, such as one that wants JSON.
  const alone = only && tooLong.length === 1 && last.length === 0 && 'text' in only;
  const saved = await save?.(alone ? only.text : parts.map(words).join('\n'));

  const cut = (part: Part): readonly Part[] => {
    if ('line' in part)
      return [changed(part, (said) => (said.length > lineLimit ? `${startOf(said, lineLimit)}…` : said))];
    if (part.text.length <= textLimit) return [part];
    const start = startOf(part.text, Math.ceil(textLimit / 2));
    const end = endOf(part.text, Math.floor(textLimit / 2));
    return [
      { text: start },
      ...own(line`${part.text.length - start.length - end.length} characters are left out here.`),
      { text: end },
    ];
  };
  return [
    ...own(
      line`This answer has ${length} characters, so parts of it are left out. ${where(saved, alone ? line`The whole text` : line`All of it`)}`,
    ),
    ...first.flatMap(cut),
    ...(last.length ? own(line`${all.length - kept.length} parts are left out here.`) : []),
    ...last.flatMap(cut),
  ];
}

function where(saved: Saved | undefined, what: Said): Said {
  if (!saved)
    return line`Its script had a page marked secret, so the whole is in no file. Return less at once, such as text.slice(0, 15000), and the rest in the next call.`;
  return 'path' in saved
    ? line`${what} is in ${new Exact(saved.path)}.`
    : line`They could not be saved on this machine: ${new PageText(saved.why)}. Once that is solved, call with \`job\`: "job-${new Word(saved.job, 40)}".`;
}

const own = (said: Draft) => write([said], (text) => text);
const words = (part: Part) => ('line' in part ? part.line : part.text);
const cost = (part: Part) =>
  'line' in part ? total(part.line.split(LINE_BREAK).map((said) => said.length + MARKED)) : part.text.length + 1;
const total = (numbers: readonly number[]) => numbers.reduce((sum, n) => sum + n, 0);

/** Texts that follow each other become one, because a script can note a thousand things. Each line stands alone. */
function tidy(parts: readonly Part[]): readonly Part[] {
  const joined: Part[] = [];
  let run: string[] = [];
  const end = () => {
    if (run.length) joined.push({ text: run.join('\n') });
    run = [];
  };
  for (const part of parts) {
    if ('text' in part) run.push(part.text);
    else {
      end();
      joined.push(...part.line.split(LINE_BREAK).map((said) => changed(part, () => said)));
    }
  }
  end();
  return joined;
}

function share(lengths: readonly number[], room: number): number {
  const sorted = lengths.toSorted((a, b) => a - b);
  let left = Math.max(0, room);
  for (const [i, length] of sorted.entries()) {
    const others = sorted.length - i;
    if (length * others > left) return Math.floor(left / others);
    left -= length;
  }
  return Infinity;
}
