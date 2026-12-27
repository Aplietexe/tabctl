// Linux inside Windows. Its agents use the browsers of that Windows.
import { existsSync } from 'node:fs';
import { release } from 'node:os';
import { output } from './run.ts';

const CMD = '/mnt/c/Windows/System32/cmd.exe';

export const isWsl = (): boolean =>
  process.platform === 'linux' && (process.env['WSL_DISTRO_NAME'] !== undefined || /microsoft/i.test(release()));

interface AroundWsl {
  readonly seen: string;
  readonly home: string;
}

export async function aroundWsl(): Promise<AroundWsl | undefined> {
  if (!isWsl() || !existsSync(CMD)) return undefined;
  const said = await output(CMD, ['/d', '/c', 'echo %USERPROFILE%']);
  const home = said
    ?.split(/\r?\n/)
    .findLast((line) => /^[a-z]:\\/i.test(line))
    ?.trim();
  const seen = home && (await output('wslpath', ['-u', home]));
  return home && seen ? { home, seen } : undefined;
}

/** Linux can start a program of Windows, but not a .cmd file. */
export const serveAround = (around: AroundWsl): readonly string[] => [
  CMD,
  '/d',
  '/c',
  `${around.home}\\.tabctl\\bin\\tabctl.cmd`,
  'serve',
];
