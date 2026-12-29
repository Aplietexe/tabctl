import { inspect } from 'node:util';
import vm from 'node:vm';
import type { Failed, ScriptLine, Unsaid } from '../../shared/facts/job.ts';
import { withoutLogin } from '../../shared/login-in-address.ts';
import type { JobId } from '../../shared/names.ts';
import { lineWithout } from './typed.ts';

/** As scripts are called in stacks. The second thread finds an endless loop by it too. */
export const FILE = 'job-';

export interface Code {
  readonly job: JobId;
  readonly text: string;
  readonly typed?: ReadonlySet<string>;
}

type Compiled = (...given: unknown[]) => () => Promise<unknown>;

/** The names are around the script, not in it, so that it can declare one of its own that is called the same. */
export function compile({ job, text }: Code, names: readonly string[]): Compiled {
  const make = (body: string): unknown =>
    new vm.Script(`(${names.join(', ')}) => async () => { 'use strict'; ${body}\n}`, {
      filename: FILE + job,
      // Ours is the line before the first of the agent's.
      lineOffset: -1,
      importModuleDynamically: vm.constants.USE_MAIN_CONTEXT_DEFAULT_LOADER,
    }).runInThisContext();
  let made: unknown;
  try {
    // One expression, such as `page.title()`, gives back what it is. An error at its very start would count as one of
    // `return`, which is not in the agent's text, so something else comes first.
    made = make(`return (0, (\n${text.replace(/;\s*$/, '')}\n));`);
  } catch {
    made = make(`\n${text}`);
  }
  return made as Compiled;
}

export function lineOf(code: Code, error: unknown): ScriptLine | undefined {
  const stack = error instanceof Error ? error.stack : undefined;
  // Syntax errors start with just the file and line. Runtime errors have a frame with a one-based column.
  const where = new RegExp(`^(?: +at (?:.*[ (])?)?${FILE}${code.job}:(\\d+)(?::(\\d+))?\\)?$`, 'm').exec(stack ?? '');
  const line = Number(where?.[1]);
  return line ? lineAt(code, line, Number(where?.[2] ?? 0)) : undefined;
}

export const failedAt = (code: Code, error: unknown): Failed =>
  error instanceof Error ? lineOf(code, error) : 'threw no Error';

/** A line of a stack. What an error says can hold the same, such as the address of a page with job offers. */
const FRAME = new RegExp(`^ +at .*${FILE}\\w+:\\d+`, 'm');

/** What is done for a script goes on later, when nobody knows any more who asked. `asked` was made at that time. */
export function withLine<T>(made: Promise<T>, asked: Error): Promise<T> {
  return made.catch((error: unknown) => {
    if (error instanceof Error && error.message.includes('\u001b')) error.message = error.message.replace(COLOUR, '');
    if (error instanceof Error && !FRAME.test(error.stack ?? '')) error.stack = `${error.stack}\n${asked.stack}`;
    throw error;
  });
}

export function lineAt({ text, typed = new Set() }: Code, line: number, column = 0): ScriptLine {
  const lines = text.split('\n');
  // What is missing at the end is noticed after it.
  const at = Math.min(line, lines.length);
  const source = lines[at - 1] ?? '';
  const show = (part: string) => withoutLogin(lineWithout(part.trim(), typed, text));
  const code = show(source) || undefined;
  if (!code || column < 1 || line !== at || column > source.length) return { number: at, code };
  const before = source.slice(0, column - 1).trim();
  return { number: at, code, offset: code.startsWith(before) ? before.length : show(before).length };
}

// oxlint-disable-next-line no-control-regex -- colours for a terminal, which Playwright puts into its messages
const COLOUR = /\u001b\[\d+m/g;

export function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return typeof error === 'string' ? error : `Thrown: ${inspect(error, { depth: 2 })}`;
  const { name, message } = error;
  const words = message
    .replace(COLOUR, '')
    .trim()
    .replace(
      /^(?:locator|page|frame|elementHandle)\.[\w$]+: Invalid frame in aria-ref selector [^\n]+/,
      '$&. Run look(page) again and use the new reference.',
    );
  return name === 'Error' || words.startsWith(name) ? words || 'an error without a message' : `${name}: ${words}`;
}

/** What went wrong, without a word that a page or a server could have put in. */
export function withoutText(error: unknown): Unsaid {
  if (!(error instanceof Error)) return { kind: 'something that is no Error', call: undefined };
  const kind = /^[A-Z][A-Za-z]{0,40}Error$/.test(error.name) ? error.name : 'Error';
  return { kind, call: CALL.exec(error.message)?.[1] };
}
const CALL =
  /^((?:page|frame|locator|elementHandle|jsHandle|browserContext|keyboard|mouse|touchscreen|request|response|route|download|fileChooser|dialog|worker|apiRequestContext)\.(?:\${1,2}|\${0,2}[a-zA-Z]{2,30})): /;

export const textOf = (value: unknown): string => (typeof value === 'string' ? value : inspect(value));
