// An independent reader of Playwright's snapshots, and a writer of made-up ones. The reader uses the YAML library that
// comes with Playwright and shares no code with src/look, so that both cannot be wrong in the same way.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as fc from 'fast-check';

interface Yaml {
  parse(text: string, options: object): unknown;
}
const bundle: { yaml: Yaml } = createRequire(import.meta.url)('playwright-core/lib/utilsBundle');

export interface Contents {
  /** Every name and every text on the page. */
  readonly words: readonly string[];
  /** References of what a person could click or type into. */
  readonly actionable: readonly string[];
  readonly others: readonly string[];
}

const ACTIONABLE =
  /^(textbox|searchbox|combobox|listbox|spinbutton|slider|checkbox|radio|switch|button|tab|menuitem|menuitemcheckbox|menuitemradio|option|treeitem|link)\b/;

export function contentsOf(snapshot: string): Contents {
  const words: string[] = [];
  const actionable: string[] = [];
  const others: string[] = [];
  const key = (text: string, isSummary: boolean, optionsBefore: number) => {
    const name = / "((?:[^"\\]|\\.)*)"/.exec(text)?.[1];
    const ref = /\[ref=(\w+)\]/.exec(name === undefined ? text : text.replace(`"${name}"`, ''))?.[1];
    // Of a closed list only the first 20 options are shown, and the chosen ones.
    const cut = text.startsWith('option') && !ref && optionsBefore >= 20 && !text.includes('[selected]');
    if (name !== undefined && !cut) words.push(String(JSON.parse(`"${name}"`)));
    if (!ref) return;
    const canAct = ACTIONABLE.test(text) || text.includes('[cursor=pointer]') || (isSummary && name !== undefined);
    (canAct ? actionable : others).push(ref);
  };
  const visit = (items: unknown, parent: string) => {
    if (typeof items === 'string') return void words.push(items);
    if (!Array.isArray(items)) return;
    for (const [i, item] of (items as unknown[]).entries()) {
      const pair: [string, unknown] | undefined =
        typeof item === 'string' ? [item, undefined] : Object.entries(item as object)[0];
      if (!pair || pair[0].startsWith('/')) continue;
      if (pair[0] !== 'text') key(pair[0], i === 0 && parent.startsWith('group') && pair[0].startsWith('generic'), i);
      visit(pair[1], pair[0]);
    }
  };
  visit(bundle.yaml.parse(snapshot, { schema: 'failsafe' }), '');
  return { words, actionable, others };
}

/** Real ones, made in Chrome from the pages next to them by test/system/words.ts. */
export const real = readdirSync(new URL('pages/', import.meta.url))
  .filter((file) => file.endsWith('.yaml'))
  .map((file) => ({
    page: file.replace('.yaml', ''),
    snapshot: readFileSync(new URL(`pages/${file}`, import.meta.url), 'utf8'),
  }));

export interface Made {
  readonly role: string;
  readonly name: string;
  readonly text: string;
  readonly states: readonly string[];
  readonly ref: boolean;
  readonly pointer: boolean;
  readonly kids: readonly Made[];
}

const odd = fc.constantFrom(
  '"',
  '\\',
  "'",
  ': ',
  ' #',
  '[ref=e1]',
  '](e1)',
  '{',
  '- ',
  '|',
  '`',
  'é',
  '😀',
  '\x85',
  '\x01',
);
const letters = fc
  .array(fc.oneof({ weight: 3, arbitrary: fc.string({ maxLength: 6 }) }, odd), { maxLength: 4 })
  .map((l) => l.join(''));
const roles =
  'generic generic generic text text text paragraph list listitem heading link button textbox combobox checkbox option table row cell gridcell img main dialog alert iframe group navigation tree treeitem listbox separator term figure progressbar emphasis blockquote tooltip'.split(
    ' ',
  );
const { page } = fc.letrec<{ page: Made }>((tie) => ({
  page: fc.record({
    role: fc.constantFrom(...roles),
    name: letters,
    text: letters,
    states: fc.subarray(['[checked]', '[disabled]', '[selected]', '[invalid]', '[expanded]', '[level=3]']),
    ref: fc.boolean(),
    pointer: fc.nat(4).map((n) => n === 0),
    kids: fc.array(tie('page'), { maxLength: 4 }),
  }),
}));
export const made = fc.array(page, { maxLength: 6 });

/** Writes it down as Playwright's renderer does, and makes every name and text unlike all others. */
export function written(pages: readonly Made[]): string {
  let count = 0;
  const lines: string[] = [];
  const needsQuotes = /[:#{}`"'\\]|^[-[&*?!>|@%,\]]|^\s|\s$|[^\x20-\x7e]/;
  const value = (text: string) =>
    needsQuotes.test(text)
      ? // oxlint-disable-next-line no-control-regex -- these are what Playwright writes this way
        `"${text.replace(/["\\]/g, '\\$&').replace(/[\x00-\x1f\x7f-\x9f]/g, (c) => `\\x${c.charCodeAt(0).toString(16).padStart(2, '0')}`)}"`
      : text;
  const unique = (text: string) => `w${++count}w ${text}`.replace(/\s+/g, ' ').trim();
  const visit = (node: Made, depth: number, inPointer: boolean) => {
    const indent = `${'  '.repeat(depth)}- `;
    if (node.role === 'text') return void lines.push(`${indent}text: ${value(unique(node.text))}`);
    const ref = node.ref ? ` [ref=e${++count}]` : '';
    const pointer = ref && node.pointer && !inPointer;
    const key = `${node.role}${node.name && ` ${JSON.stringify(unique(node.name))}`}${node.states.map((s) => ` ${s}`).join('')}${ref}${pointer ? ' [cursor=pointer]' : ''}`;
    const quoted = /[:#{}`'\\]|[^\x20-\x7e]/.test(key) ? `'${key.replaceAll("'", "''")}'` : key;
    if (node.kids.length) {
      lines.push(`${indent}${quoted}:`);
      if (node.role === 'link') lines.push(`  ${indent}/url: ${value(node.text || '/')}`);
      for (const kid of node.kids) visit(kid, depth + 1, inPointer || pointer !== '');
    } else lines.push(`${indent}${quoted}${node.text ? `: ${value(unique(node.text))}` : ''}`);
  };
  for (const node of pages) visit(node, 0, false);
  return lines.join('\n');
}
