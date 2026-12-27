// What arrives from another program is unknown until it has been checked here. Fields nobody knows are left out, because
// a newer version may have added them.
import type { BrowserKind, Place } from './names.ts';
import type { Answer, Ask, FileStep, FromMachine, Part, Stepped, ToMachine, UpdateStep } from './wire.ts';

export type Check<T> = (value: unknown) => T;

class Unfit extends Error {}

const kind =
  <T>(name: string, is: (value: unknown) => value is T): Check<T> =>
  (value) => {
    if (!is(value)) throw new Unfit(`expected ${name}`);
    return value;
  };

export const text = kind('text', (value) => typeof value === 'string');
export const number = kind('a number', (value): value is number => typeof value === 'number' && Number.isFinite(value));
export const flag = kind('true or false', (value) => typeof value === 'boolean');
const yes = kind('true', (value) => value === true);
export const record = kind(
  'an object',
  (value): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null && !Array.isArray(value),
);
export const oneOf = <const T extends readonly string[]>(...known: T): Check<T[number]> =>
  kind(known.join(' or '), (value): value is T[number] => known.some((one) => one === value));

export const list =
  <T>(check: Check<T>): Check<readonly T[]> =>
  (value) => {
    if (!Array.isArray(value)) throw new Unfit('expected a list');
    return value.map(check);
  };

type Checks<T> = { readonly [K in keyof T]: Check<T[K]> };

export const object =
  <R extends object, O extends object = object>(required: Checks<R>, optional?: Checks<O>): Check<R & Partial<O>> =>
  (value) => {
    const given = record(value);
    const fields = [...Object.entries(required), ...Object.entries(optional ?? {})] as [string, Check<unknown>][];
    const found = fields.flatMap(([name, check]) => {
      if (given[name] === undefined && !(name in required)) return [];
      try {
        return [[name, check(given[name])]];
      } catch (error) {
        throw new Unfit(`${name}: ${error instanceof Error ? error.message : 'unfit'}`);
      }
    });
    return Object.fromEntries(found) as R & Partial<O>;
  };

export const tagged =
  <T extends { readonly [K in Tag]: string }, Tag extends string>(
    tag: Tag,
    checks: { readonly [K in T[Tag]]: Check<Omit<Extract<T, { readonly [P in Tag]: K }>, Tag>> },
  ): Check<T> =>
  (value) => {
    const name = text(record(value)[tag]);
    if (!Object.hasOwn(checks, name)) throw new Unfit(`unknown ${tag} "${name.slice(0, 40)}"`);
    const check = (checks as Readonly<Record<string, Check<object>>>)[name];
    return { [tag]: name, ...check?.(value) } as T;
  };

export const browserKind: Check<BrowserKind> = oneOf('chrome', 'vivaldi');
export const place: Check<Place> = object({}, { machine: text, browser: browserKind, profile: text });

export const parseAsk: Check<Ask> = tagged<Ask, 'ask'>('ask', {
  run: object(
    { version: text, job: text, call: text, code: text, files: list(text), at: text, waitMs: number },
    { tab: text },
  ),
  collect: object({ job: text, had: number, waitMs: number, at: text }),
  list: object({ at: text }),
  stop: object({ job: text, at: text }),
  interrupt: object({ call: text }),
  version: object({}),
  front: object({}),
  hold: object({ forMs: number }, { update: text }),
  sure: object({}, { update: text }),
  release: object({}, { update: text }),
  switch: object({ reloadExtension: flag }, { update: text, to: text }),
  inherit: object({ secrets: text }),
});

const part: Check<Part> = (value) =>
  'line' in record(value) ? object({ line: text })(value) : object({ text: text })(value);

export const parseAnswer: Check<Answer> = object(
  { ok: flag, parts: list(part) },
  {
    files: list(text),
    images: list(object({ mime: text, base64: text })),
    onlyInMemory: yes,
    running: object({ job: text, had: number }),
    again: oneOf('updating', 'starting'),
    neverRan: flag,
    unknownJob: flag,
    version: text,
    secrets: text,
    front: number,
    leftMs: number,
  },
);

const parseUpdateStep: Check<UpdateStep> = tagged<UpdateStep, 'do'>('do', {
  receive: object({ version: text, path: text, sha256: text }),
  hold: object({ forMs: number }, { update: text }),
  sure: object({}, { update: text }),
  release: object({}, { update: text }),
  switch: object({ version: text }, { update: text }),
});

const parseFileStep: Check<FileStep> = tagged<FileStep, 'do'>('do', {
  begin: object({ name: text }),
  chunk: object({ path: text, at: number, base64: text }),
  end: object({ path: text, size: number, sha256: text }),
  stat: object({ path: text }),
  read: object({ path: text, at: number, length: number }),
});

const parseStepped: Check<Stepped> = object({ ok: flag, why: text }, { version: text, running: list(text) });

const n = { n: number };

export const parseToMachine: Check<ToMachine> = (value) => {
  const given = record(value);
  if ('ask' in given) return object({ ...n, place, ask: parseAsk })(value);
  if ('step' in given) return object({ ...n, step: parseUpdateStep })(value);
  if ('file' in given) return object({ ...n, file: parseFileStep })(value);
  if ('meet' in given) return object({ ...n, meet: commands })(value);
  return object({ ...n, browsers: yes })(value);
};

export const parseFromMachine: Check<FromMachine> = (value) => {
  const given = record(value);
  if ('answer' in given) return object({ ...n, answer: parseAnswer }, { browser: text })(value);
  if ('step' in given) return object({ ...n, step: parseStepped })(value);
  if ('browsers' in given) return object({ ...n, browsers: list(text) })(value);
  if ('met' in given) return object({ ...n, met: list(object({ name: text, why: text })) })(value);
  if ('file' in given)
    return object({ ...n, file: object({}, { path: text, base64: text, size: number, sha256: text }) })(value);
  return object({ ...n, failed: text })(value);
};

export const commands: Check<Readonly<Record<string, readonly string[]>>> = (value) =>
  Object.fromEntries(Object.entries(record(value)).map(([name, command]) => [name, list(text)(command)]));
