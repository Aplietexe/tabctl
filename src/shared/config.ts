import { hostname } from 'node:os';
import { inHome, readText, replaceFile } from './home.ts';
import type { BrowserKind } from './names.ts';
import { browserKind, commands, object, text } from './wire-in.ts';
import type { Check } from './wire-in.ts';

export interface Config {
  readonly name: string;
  readonly machines: Readonly<Record<string, readonly string[]>>;
  readonly start?: string;
  readonly browser?: BrowserKind;
}

const parse: Check<Config> = object({ name: text, machines: commands }, { start: text, browser: browserKind });

const file = (): string => inHome('config.json');

export async function readConfig(): Promise<Config> {
  const found = await readText(file());
  if (found === undefined) return { name: usualName(), machines: {} };
  try {
    return parse(JSON.parse(found));
  } catch (error) {
    throw new Error(`${file()} cannot be read: ${error instanceof Error ? error.message : 'unknown'}`, {
      cause: error,
    });
  }
}

export const writeConfig = (config: Config): Promise<void> =>
  replaceFile(file(), `${JSON.stringify(config, null, 2)}\n`);

/** Names of machines are the first part of the names of tabs, so they are plain words. */
export const machineName = (name: string): string | undefined =>
  /^[a-z0-9][a-z0-9_.-]{0,40}$/i.test(name) && !/^(chrome|vivaldi|job-.*|list|\d+)$/i.test(name) ? name : undefined;

const usualName = (): string => machineName(hostname().split('.')[0]?.toLowerCase() ?? '') ?? 'here';
