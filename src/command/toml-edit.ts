// Changes our own tables in a TOML file of another program and leaves every other character as it is.
import { Broken } from './json-edit.ts';

type Path = readonly string[];
interface Statement {
  readonly start: number;
  readonly end: number;
  readonly is: 'table' | 'tables' | 'value';
  readonly path: Path;
  readonly table: Path;
  readonly value: string;
}

const KEY = /[ \t]*(?:([A-Za-z0-9_-]+)|"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)')[ \t]*/y;
const NOTHING = /(?:[\s\uFEFF]|#[^\n]*)*/y;
const STRING = /"""(?:[^\\]|\\[\s\S])*?"{3,5}|'''[\s\S]*?'{3,5}|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'/y;

function statements(text: string): readonly Statement[] {
  const all: Statement[] = [];
  let at = 0;
  let table: Path = [];
  const broken = () => new Broken(`it is not TOML at line ${text.slice(0, at).split('\n').length}`);
  const take = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const found = pattern.exec(text);
    if (found) at += found[0].length;
    return found;
  };
  const path = (): Path => {
    const keys: string[] = [];
    do {
      const key = take(KEY);
      if (!key) throw broken();
      keys.push(key[1] ?? key[3] ?? unescaped(key[2] ?? ''));
    } while (take(/\./y));
    return keys;
  };
  const value = (): string => {
    const start = at;
    let deep = 0;
    for (;;) {
      const next = text[at];
      if (next === undefined || (deep === 0 && (next === '\n' || next === '#'))) break;
      if (next === '#') take(NOTHING);
      else if (next === '"' || next === "'") {
        if (!take(STRING)) throw broken();
      } else {
        if (next === '[' || next === '{') deep += 1;
        if (next === ']' || next === '}') deep -= 1;
        at += 1;
      }
    }
    const found = text.slice(start, at).trimEnd();
    if (deep !== 0 || !found) throw broken();
    return found;
  };
  for (;;) {
    take(NOTHING);
    if (at >= text.length) return all;
    const start = at;
    const opens = take(/\[\[?/y)?.[0];
    const keys = path();
    if (opens) {
      if (!take(opens === '[' ? /\]/y : /\]\]/y)) throw broken();
      table = keys;
      all.push({ start, end: at, is: opens === '[' ? 'table' : 'tables', path: keys, table: keys, value: '' });
    } else {
      if (!take(/=[ \t]*/y)) throw broken();
      const from = at;
      const given = value();
      all.push({ start, end: from + given.length, is: 'value', path: [...table, ...keys], table, value: given });
    }
    if (!/^[ \t]*(#[^\n]*)?(\r?\n|$)/.test(text.slice(all.at(-1)?.end))) throw broken();
  }
}

function unescaped(text: string): string {
  try {
    return JSON.parse(`"${text}"`) as string;
  } catch {
    return text;
  }
}

const same = (a: Path, b: Path): boolean => a.length === b.length && a.every((key, i) => key === b[i]);
const within = (path: Path, outer: Path): boolean =>
  path.length >= outer.length && same(path.slice(0, outer.length), outer);

const lineEnd = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

export const writtenAt = (text: string, path: Path): string | undefined =>
  statements(text).find((one) => one.is === 'value' && same(one.path, path))?.value;

/**
 * Sets keys of one table, which is added at the end when it is missing. Throws when the table is there in a form in which
 * nothing can be added after it, such as `servers = { a = 1 }`.
 */
export function setTable(text: string, table: Path, values: Readonly<Record<string, string>>): string {
  const all = statements(text);
  const end = lineEnd(text);
  const inTheWay = all.find(({ is, path, table: around }) => {
    if (is === 'tables') return within(table, path);
    return is === 'value' && (within(table, path) || (within(path, table) && !within(around, table)));
  });
  if (inTheWay) throw new Broken(inAnotherForm(text, inTheWay, table));
  const header = all.find((one) => one.is === 'table' && same(one.path, table));
  const lines = (keys: readonly string[]) => keys.map((key) => `${key} = ${values[key]}`);
  if (!header) {
    return withTables(text, [`[${table.join('.')}]`, ...lines(Object.keys(values)), ''].join(end));
  }
  let next = text;
  const missing = Object.keys(values).filter((key) => !all.some((one) => same(one.path, [...table, key])));
  if (missing.length) next = next.slice(0, header.end) + [``, ...lines(missing)].join(end) + next.slice(header.end);
  for (const [key, value] of Object.entries(values)) {
    const now = statements(next).find((one) => one.is === 'value' && same(one.path, [...table, key]));
    if (now && now.value !== value) next = next.slice(0, now.end - now.value.length) + value + next.slice(now.end);
  }
  return next;
}

const inAnotherForm = (text: string, { path, start }: Statement, table: Path): string =>
  `${path.join('.')} in line ${text.slice(0, start).split('\n').length} is written in another form than the table [${table.join('.')}]`;

export function mustNotHave(text: string, table: Path, isIt: (value: string) => boolean): void {
  const found = statements(text).find(
    ({ is, path, value }) => is === 'value' && (within(table, path) || within(path, table)) && isIt(value),
  );
  if (found) throw new Broken(inAnotherForm(text, found, table));
}

export function withTables(text: string, more: string): string {
  const end = lineEnd(text);
  const before = text === '' || text.endsWith('\n') ? text : text + end;
  return `${before}${before.trim() ? end : ''}${more}`;
}

function tables(text: string, table: Path): readonly { readonly start: number; readonly end: number }[] {
  const all = statements(text);
  return all
    .filter((one) => one.is !== 'value' && within(one.path, table))
    .map((header) => {
      const own = all.slice(all.indexOf(header) + 1);
      const until = own.findIndex((one) => one.is !== 'value');
      const last = (until < 0 ? own : own.slice(0, until)).at(-1) ?? header;
      return { start: header.start, end: last.end + (/^[^\n]*(\n|$)/.exec(text.slice(last.end))?.[0].length ?? 0) };
    });
}

export function removeTable(text: string, table: Path): string {
  let next = text;
  for (const { start, end } of tables(text, table).toReversed())
    next = next.slice(0, start).replace(/(^|\n)[ \t]*\r?\n[ \t]*$/, '$1') + next.slice(end);
  return next;
}
export const tableText = (text: string, table: Path): string =>
  tables(text, table)
    .map(({ start, end }) => text.slice(start, end))
    .join(lineEnd(text));
