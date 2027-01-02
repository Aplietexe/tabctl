// The other machines: finding the command that starts tabctl there, and telling them about each other. Each machine tries
// the way it was told, because a name that works on one can be unknown on the next.
import { Link, linkTo } from '../connector/link.ts';
import { system } from '../os/system.ts';
import { aroundWsl, serveAround } from '../os/wsl.ts';
import { machineName, readConfig, writeConfig } from '../shared/config.ts';
import type { Config } from '../shared/config.ts';
import { home, readJson } from '../shared/home.ts';
import { checked } from '../shared/reach.ts';
import { object, text } from '../shared/wire-in.ts';

export type Command = readonly string[];
type Commands = Readonly<Record<string, Command>>;
export type Met = { readonly name: string; readonly command: Command; readonly why: string };

export function parseMachine(given: string): readonly [string, Command] {
  const [, name = '', way = ''] = /^([^=]+)=(.+)$/s.exec(given.trim()) ?? [];
  const words = [...way.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((word) => word[1] ?? word[2] ?? word[3] ?? '');
  if (!machineName(name) || !words.length)
    throw new Error(`"${given}" is not a machine. Write it like pc="ssh pc". A name has letters, digits, - and _`);
  return [name, words];
}

/** With `serve` at the end it is the whole command. Otherwise it is the way there, and tabctl is where it always is. */
const serveCommands = (way: Command): readonly Command[] =>
  way.at(-1) === 'serve'
    ? [way]
    : [
        [...way, '.tabctl/bin/tabctl', 'serve'],
        [...way, '.tabctl\\bin\\tabctl.cmd', 'serve'],
      ];

export async function reach(name: string, way: Command): Promise<Met> {
  let first = '';
  for (const command of serveCommands(way)) {
    const why = await tryOut(name, command);
    if (!why) return { name, command, why };
    first ||= why;
  }
  return { name, command: way, why: first };
}

async function tryOut(name: string, command: Command): Promise<string> {
  const link = new Link(name, command);
  try {
    await link.browsers();
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : 'unknown';
  } finally {
    link.close();
  }
}

/** Agents on Linux start on another machine, because tabctl does not support Chrome there. */
export function withStart(config: Config): Config {
  const [first] = Object.keys(config.machines);
  return system.kind !== 'linux' || config.start || !first ? config : { ...config, start: first };
}

export async function meet(machines: Commands): Promise<readonly Met[]> {
  const config = await readConfig();
  const others = Object.entries(machines).filter(([name]) => name !== config.name);
  const met = await Promise.all(
    others.map(async ([name, way]) => {
      if (!machineName(name)) return { name, command: way, why: 'this is not a name for a machine' };
      const known = config.machines[name];
      const before = known && (await reach(name, known));
      return before && !before.why ? before : reach(name, way);
    }),
  );
  const added = met.filter(({ why }) => !why).map(({ name, command }) => [name, command] as const);
  if (added.length) {
    const now = await readConfig();
    await writeConfig(withStart({ ...now, machines: { ...now.machines, ...Object.fromEntries(added) } }));
  }
  return met;
}

export async function introduce(
  { name: me, machines }: Config,
  mine: (from: string) => Command | undefined,
): Promise<readonly { readonly at: string; readonly name: string; readonly why: string }[]> {
  const failed = await Promise.all(
    Object.entries(machines).map(async ([at, command]) => {
      const here = mine(at);
      const others = Object.entries({ ...machines, ...(here && { [me]: here }) }).filter(([name]) => name !== at);
      if (!others.length) return [];
      try {
        const met = await linkTo(at, command).meet(Object.fromEntries(others));
        return met.filter(({ why }) => why).map(({ name, why }) => ({ at, name, why }));
      } catch (error) {
        return [{ at, name: 'the others', why: error instanceof Error ? error.message : 'unknown' }];
      }
    }),
  );
  return failed.flat();
}

export async function windowsAround(): Promise<Met | undefined> {
  const around = await aroundWsl();
  if (!around) return undefined;
  const name = checked(object({ name: text }), await readJson(`${around.seen}/.tabctl/config.json`))?.name;
  const command = serveAround(around);
  return name ? reach(name, command) : { name: 'Windows', command, why: 'tabctl is not set up there' };
}

export const fromWindows = (): Command => [
  'wsl.exe',
  '-d',
  process.env['WSL_DISTRO_NAME'] ?? 'Ubuntu',
  '--exec',
  `${home()}/bin/tabctl`,
  'serve',
];
