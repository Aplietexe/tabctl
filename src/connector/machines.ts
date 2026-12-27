import { Name } from '../shared/answer.ts';
import type { Config } from '../shared/config.ts';
import type { Place } from '../shared/names.ts';
import type { Answer, Ask } from '../shared/wire.ts';
import { linkTo } from './link.ts';
import type { Link, Reply } from './link.ts';
import { says } from './arrive.ts';
import { askHere, browsersHere } from './local.ts';

export interface Far {
  readonly name: string;
  readonly link: () => Link;
}

export function farMachine(config: Config, name: string): Far | undefined {
  const command = config.machines[name];
  return name === config.name || !command ? undefined : { name, link: () => linkTo(name, command) };
}

export const startMachine = (config: Config): string => config.start?.split('/')[0] ?? config.name;

export const allMachines = (config: Config): readonly string[] => [
  ...new Set([startMachine(config), config.name, ...Object.keys(config.machines)]),
];

export const send = (far: Far | undefined, place: Place, ask: Ask): Promise<Reply> =>
  far ? far.link().ask(place, ask) : askHere(place, ask);

export async function reachable(config: Config, names: readonly string[]): Promise<readonly string[]> {
  const found = await Promise.all(
    names.map(async (name) => {
      const far = farMachine(config, name);
      const browsers = await within(far ? far.link().browsers() : browsersHere(), 3000).catch(() => undefined);
      return (browsers ?? []).map((browser) => `${name}/${browser}`);
    }),
  );
  return found.flat();
}

export async function notThere(config: Config, machine: string, error: Error): Promise<Answer> {
  const there = await reachable(
    config,
    allMachines(config).filter((name) => name !== machine),
  );
  return says({
    about: 'machine',
    is: 'not reached',
    machine: Name.browser(machine),
    error: error.message,
    others: there.map((name) => Name.browser(name)),
  });
}

export async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(done, Math.max(0, ms), undefined);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
