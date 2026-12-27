import { changed, Name, newMark, render, write } from '../shared/answer.ts';
import { sayAll } from '../shared/facts.ts';
import type { Fact } from '../shared/facts.ts';
import { fit } from '../shared/fit.ts';
import type { Saved } from '../shared/fit.ts';
import { inHome, privateFolder, replaceFile } from '../shared/home.ts';
import type { JobId } from '../shared/names.ts';
import type { Answer, Part } from '../shared/wire.ts';
import { fetchOne, forgetOwn, freeName } from './files.ts';
import type { Link } from './link.ts';

export interface Result {
  readonly content: readonly (
    | { readonly type: 'text'; readonly text: string }
    | { readonly type: 'image'; readonly mimeType: string; readonly data: string }
  )[];
  readonly isError: boolean;
}

export async function toResult(answer: Answer, name: string): Promise<Result> {
  const save = async (whole: string): Promise<Saved> => {
    void forgetOwn().catch(() => {});
    try {
      await privateFolder(inHome('answers', name));
      const path = await freeName(inHome('answers', name, 'answer.txt'));
      await replaceFile(path, whole);
      return { path };
    } catch (error) {
      return { why: error instanceof Error ? error.message : 'unknown', job: name };
    }
  };
  const [first] = answer.parts;
  // Every answer starts with a line of ours: from its mark the agent knows which others are. Also one with only pictures.
  const opening = first && 'line' in first ? [] : said({ about: 'call', is: 'answer' });
  const parts = await fit([...opening, ...answer.parts], answer.onlyInMemory ? undefined : save);
  const images = (answer.images ?? []).map(
    ({ mime, base64 }) => ({ type: 'image', mimeType: mime, data: base64 }) as const,
  );
  return { content: [{ type: 'text', text: render({ parts }, newMark()) }, ...images], isError: !answer.ok };
}

/** The connector knows no password, and what it says has none. The program took them out of the rest. */
const said = (...facts: readonly Fact[]): readonly Part[] => write(sayAll(facts), (text) => text);

export const says = (...facts: readonly Fact[]): Answer => ({ ok: false, parts: said(...facts) });

export async function bringFiles(
  answer: Answer,
  job: JobId,
  machine?: { readonly name: string; readonly link: () => Link },
): Promise<Answer> {
  if (!answer.files?.length) return answer;
  const here = new Map<string, string>();
  const missing: Part[] = [];
  for (const file of answer.files) {
    if (!machine) break;
    try {
      here.set(file, await fetchOne(machine.link, file, inHome('files', job)));
    } catch (error) {
      const why = error instanceof Error ? error.message : 'unknown';
      const again = Name.job(machine.name, job);
      missing.push(...said({ about: 'call', is: 'file not fetched', path: file, error: why, job: again }));
    }
  }
  const parts = here.size ? answer.parts.map((part) => renamed(part, here)) : answer.parts;
  const told = parts.map((part) => ('line' in part ? part.line : part.text)).join('\n');
  const untold = (machine ? [...here.values()] : answer.files).filter(
    (file) => !told.includes(file) && !told.includes(asInJson(file)),
  );
  return {
    ...answer,
    ok: answer.ok && missing.length === 0,
    parts: [...parts, ...untold.flatMap((path) => said({ about: 'call', is: 'file', path })), ...missing],
  };
}

const asInJson = (text: string): string => JSON.stringify(text).slice(1, -1);

/** Paths appear as they are, as inside JSON, and those of Windows also with / in between. */
export function renamed(part: Part, here: ReadonlyMap<string, string>): Part {
  const names = new Map(
    [...here].flatMap(([from, to]) => [
      [asInJson(from), asInJson(to)],
      [from.replaceAll('\\', '/'), to],
      [from, to],
    ]),
  );
  // The longest first: /x/a.pdf is also the start of /x/a.pdf.zip.
  const longest = [...names.keys()].toSorted((a, b) => b.length - a.length);
  const pattern = new RegExp(longest.map((name) => RegExp.escape(name)).join('|'), 'g');
  return changed(part, (words) => words.replace(pattern, (name) => names.get(name) ?? name));
}
