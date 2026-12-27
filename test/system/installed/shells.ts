// The shells in which people and agents type commands on this system, and what is in a file that they downloaded.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { run } from '../person.ts';
import type { Ran } from '../person.ts';

export interface Shell {
  readonly name: string;
  /** Runs what somebody types there. */
  does(script: string, folder: string, env?: NodeJS.ProcessEnv): Promise<Ran>;
}

const system32 = path.join(process.env['SystemRoot'] ?? '', 'System32');
const PWSH = path.join(process.env['ProgramFiles'] ?? '', 'PowerShell', '7', 'pwsh.exe');

const powershell = (name: string, program: string): Shell => ({
  name,
  // The code of the last command is that of the shell only in this way.
  does: (script, cwd, env = process.env) =>
    run(program, ['-NoProfile', '-Command', `${script}; exit $LASTEXITCODE`], '', { cwd, env }),
});

const cmd: Shell = {
  name: 'cmd',
  does: (script, cwd, env = process.env) =>
    run(path.join(system32, 'cmd.exe'), ['/d', '/s', '/c', `"${script}"`], '', {
      cwd,
      env,
      windowsVerbatimArguments: true,
    }),
};

const sh: Shell = {
  name: 'sh',
  does: (script, cwd, env = process.env) => run('/bin/sh', ['-c', script], '', { cwd, env }),
};

/** PowerShell 7 comes first: what it gives to its children is not made for the Windows PowerShell below them. */
export const SHELLS: readonly Shell[] =
  process.platform === 'win32'
    ? [
        ...(existsSync(PWSH) ? [powershell('PowerShell 7', PWSH)] : []),
        powershell('Windows PowerShell', path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')),
        cmd,
      ]
    : [sh];

export const FIRST_START = process.platform === 'win32' ? '.\\tabctl' : './tabctl';

/** `tabctl setup` of an installed version, as its own texts write it. */
export const installedCommand = (home: string, shell: Shell): string => {
  if (process.platform !== 'win32') return `'${home}/bin/tabctl'`;
  const file = `${home}\\bin\\tabctl.cmd`;
  return shell.name === 'cmd' ? `"${file}"` : `& '${file}'`;
};
