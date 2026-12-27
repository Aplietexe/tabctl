// Where Claude Code, Codex and Antigravity keep their tools and what they may do without asking. Seen in Claude Code
// 2.1.358, Codex 0.180.0 and the documentation of Antigravity 1.6.4.
import { homedir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isThere } from '../os/host-file.ts';
import { inHome } from '../shared/home.ts';
import { checked } from '../shared/reach.ts';
import { record } from '../shared/wire-in.ts';
import { add, remove, removeItem, set, valueAt } from './json-edit.ts';
import type { Path } from './json-edit.ts';
import { giveAllBack, put } from './kept.ts';
import type { Change } from './kept.ts';
import { mustNotHave, removeTable, setTable, tableText, withTables, writtenAt } from './toml-edit.ts';

interface Harness {
  readonly name: string;
  readonly signs: readonly string[];
  readonly program: string;
  readonly changes: readonly (Change & Whose)[];
}
interface Whose {
  readonly isTheirs?: (text: string) => boolean;
}

const exe = process.platform === 'win32' ? '.exe' : '';
const nodeFile = (): string => inHome('node', `node${exe}`);
const connectorFile = (): string => inHome('connector', 'mcp.ts');

function harnesses(): readonly Harness[] {
  const command = nodeFile();
  const args = [connectorFile()];
  const at = (...parts: readonly string[]) => path.join(homedir(), ...parts);

  const moved = process.env['CLAUDE_CONFIG_DIR'];
  const claude = moved || at('.claude');
  const claudeState = moved ? path.join(moved, '.claude.json') : at('.claude.json');
  const codex = process.env['CODEX_HOME'] || at('.codex');
  return [
    {
      name: 'Claude Code',
      signs: [claude, claudeState],
      program: 'claude',
      changes: [
        {
          kind: 'Claude Code: tool',
          file: claudeState,
          lock: `${claudeState}.lock`,
          ...server({ type: 'stdio', command, args }, { env: {} }),
        },
        { kind: 'Claude Code: rule', file: path.join(claude, 'settings.json'), ...rule('mcp__tabctl__browser') },
      ],
    },
    {
      name: 'Codex',
      signs: [codex],
      program: 'codex',
      changes: [{ kind: 'Codex: tool', file: path.join(codex, 'config.toml'), ...tables(command, args) }],
    },
    {
      name: 'Antigravity',
      signs: [at('.gemini', 'antigravity-cli'), at('.gemini', 'config')],
      program: 'agy',
      changes: [
        {
          kind: 'Antigravity: tool',
          file: at('.gemini', 'config', 'mcp_config.json'),
          ...server({ command, args }, { disabled: false, env: {} }),
        },
        {
          kind: 'Antigravity: rule',
          file: at('.gemini', 'antigravity-cli', 'settings.json'),
          ...rule('mcp(tabctl/browser)'),
        },
      ],
    },
  ];
}

type Edit = Pick<Change, 'put' | 'take'> & Whose;
const orEmpty = (text: string): string => (text.trim() ? text : '{}\n');

/**
 * A tool with our name is ours if it starts our connector. `ours` is repaired then. `first` is only written with a new
 * entry: what the person changed there stays.
 */
function server(ours: Readonly<Record<string, unknown>>, first: Readonly<Record<string, unknown>>): Edit {
  const at: Path = ['mcpServers', 'tabctl'];
  const ourTool = (text: string) => {
    const tool = checked(record, valueAt(orEmpty(text), at));
    return tool && isDeepStrictEqual(tool['args'], ours['args']) ? tool : undefined;
  };
  const theirs = (text: string) => (ourTool(text) ? undefined : valueAt(orEmpty(text), at));
  return {
    isTheirs: (text) => theirs(text) !== undefined,
    put(text) {
      const now = ourTool(text);
      if (!now) return set(orEmpty(text), at, { ...ours, ...first });
      const wrong = Object.entries(ours).filter(([key, value]) => !isDeepStrictEqual(now[key], value));
      return wrong.reduce((next, [key, value]) => set(next, [...at, key], value), text);
    },
    take(text, before) {
      if (!text.trim() || theirs(text) !== undefined) return text;
      const replaced = before === undefined ? undefined : theirs(before);
      if (replaced !== undefined && ourTool(text)) return set(text, at, replaced);
      return emptied(remove(text, at), before, [at.slice(0, 1)]);
    },
  };
}

function rule(name: string): Edit {
  const at: Path = ['permissions', 'allow'];
  return {
    put: (text) => add(orEmpty(text), at, name),
    take(text, before) {
      // It was there before us, or setup did nothing to it.
      if (!text.trim() || before === undefined || add(orEmpty(before), at, name) === before) return text;
      return emptied(removeItem(text, at, name), before, [at, at.slice(0, 1)]);
    },
  };
}

function emptied(text: string, before: string | undefined, paths: readonly Path[]): string {
  return paths.reduce((next, at) => {
    const left = valueAt(next, at);
    const empty = typeof left === 'object' && left !== null && Object.keys(left).length === 0;
    return empty && before !== undefined && (!before.trim() || valueAt(before, at) === undefined)
      ? remove(next, at)
      : next;
  }, text);
}

/** Codex keeps these from its tools unless they are named. Without them SSH finds no key and browsers find no screen. */
const VARIABLES = [
  'SSH_AUTH_SOCK',
  'SSH_CONNECTION',
  'DISPLAY',
  'WAYLAND_DISPLAY',
  'XAUTHORITY',
  'DBUS_SESSION_BUS_ADDRESS',
  'XDG_RUNTIME_DIR',
  'WSL_DISTRO_NAME',
  'WSL_INTEROP',
];

function tables(command: string, args: readonly string[]): Edit {
  const at = ['mcp_servers', 'tabctl'];
  const values = {
    command: JSON.stringify(command),
    args: JSON.stringify(args),
    env_vars: `[${VARIABLES.map((name) => JSON.stringify(name)).join(', ')}]`,
  };
  const tool = [...at, 'tools', 'browser'];
  /** Codex can have written it in another way, with other quotes. */
  const startsOurs = (value: string) => args.every((one) => value.includes(one) || value.includes(JSON.stringify(one)));
  const isOurs = (text: string) => startsOurs(writtenAt(text, [...at, 'args']) ?? '');
  const theirs = (text: string) => (isOurs(text) ? '' : tableText(text, at));
  return {
    isTheirs: (text) => theirs(text) !== '',
    put: (text) =>
      setTable(setTable(theirs(text) ? removeTable(text, at) : text, at, values), tool, { approval_mode: '"approve"' }),
    take(text, before = '') {
      if (theirs(text)) return text;
      const left = removeTable(text, at);
      mustNotHave(left, at, startsOurs);
      const replaced = theirs(before);
      return replaced && isOurs(text) ? withTables(left, replaced) : left;
    },
  };
}

export type Told =
  | { readonly name: string; readonly is: 'ready' | 'changed' | 'took the place of another' | 'missing' }
  | Refused;
interface Refused {
  readonly name: string;
  readonly is: 'refused';
  readonly file: string;
  readonly why: string;
  readonly add: string;
}

async function isInstalled({ signs, program }: Harness): Promise<boolean> {
  const folders = (process.env['PATH'] ?? '').split(path.delimiter).filter(Boolean);
  const names = process.platform === 'win32' ? [`${program}.exe`, `${program}.cmd`] : [program];
  const files = folders.flatMap((folder) => names.map((name) => path.join(folder, name)));
  const found = await Promise.all([...signs, ...files].map(isThere));
  return found.includes(true);
}

export function addTool(): Promise<readonly Told[]> {
  return Promise.all(
    harnesses().map(async (harness): Promise<Told> => {
      const { name } = harness;
      if (!(await isInstalled(harness))) return { name, is: 'missing' };
      let is: 'ready' | 'changed' | 'took the place of another' = 'ready';
      for (const change of harness.changes) {
        try {
          const before = await put(change);
          if (before === undefined) continue;
          if (change.isTheirs?.(before)) is = 'took the place of another';
          else if (is === 'ready') is = 'changed';
        } catch (error) {
          const why = error instanceof Error ? error.message : 'unknown';
          return { name, is: 'refused', file: change.file, why, add: change.put('') };
        }
      }
      return { name, is };
    }),
  );
}

export const removeTool = (): Promise<readonly string[]> => giveAllBack(harnesses().flatMap(({ changes }) => changes));
