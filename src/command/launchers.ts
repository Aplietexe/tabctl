// `bin/tabctl` for people and agents, `bin/program` for the browsers. They read which version is in use each time.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { home, inHome } from '../shared/home.ts';

const STARTS = { tabctl: 'command', program: 'program' };

export const programFile = (): string => inHome('bin', process.platform === 'win32' ? 'program.cmd' : 'program');

export function launchers(): Readonly<Record<string, Buffer>> {
  const [ending, text] = process.platform === 'win32' ? ['.cmd', forWindows] : ['', forShell];
  return Object.fromEntries(Object.entries(STARTS).map(([name, part]) => [name + ending, Buffer.from(text(part))]));
}

/**
 * `cmd` reads these files line by line and opens them again for each. An update puts another one there while the last line
 * runs, and `setup --remove` takes it away. `(goto)` makes it forget the file, and its own error with it, so each way out
 * then sets the result again.
 */
const forWindows = (part: string): string =>
  [
    '@echo off',
    'setlocal',
    'for %%I in ("%~dp0..") do set "TABCTL_HOME=%%~fI"',
    'set /p TABCTL_VERSION=<"%TABCTL_HOME%\\current"',
    `"%TABCTL_HOME%\\node\\node.exe" "%TABCTL_HOME%\\versions\\%TABCTL_VERSION%\\src\\${part}\\main.ts" %* && ((goto) 2>nul & ver >nul) || ((goto) 2>nul & cmd /d /c exit 1)`,
    '',
  ].join('\r\n');

const forShell = (part: string): string => `#!/bin/sh
export TABCTL_HOME='${home().replaceAll("'", `'\\''`)}'
read -r version < "$TABCTL_HOME/current" || exit 1
exec "$TABCTL_HOME/node/node" "$TABCTL_HOME/versions/$version/src/${part}/main.ts" "$@"
`;

const TIME_TO_BEGIN = 30_000;

/**
 * Starts the program once, as a browser does. It says hello before it knows which browser it is, and touches nothing until
 * it gets an answer. Gives back why it did not, or nothing.
 */
export function whyNotStarted(): Promise<string | undefined> {
  const cmd = path.join(process.env['SystemRoot'] || 'C:\\Windows', 'System32', 'cmd.exe');
  // As a browser writes it. In any other way a folder with & or ( in its name is not found.
  const [command, args] =
    process.platform === 'win32' ? [cmd, ['/d', '/s', '/c', `""${programFile()}""`]] : [programFile(), []];
  return new Promise((done) => {
    const child = spawn(command, args, { stdio: 'pipe', windowsHide: true, windowsVerbatimArguments: true });
    let began = false;
    let complaint = '';
    const end = (why?: string) => {
      clearTimeout(late);
      done(why);
    };
    const late = setTimeout(() => {
      end(`it said nothing within ${TIME_TO_BEGIN / 1000} seconds`);
      child.kill();
    }, TIME_TO_BEGIN);
    // The browser is gone for it, and it ends.
    child.stdout.once('data', () => {
      began = true;
      child.stdin.end();
    });
    child.stdin.on('error', () => {});
    child.stderr.on('data', (data: Buffer) => (complaint = (complaint + data.toString()).slice(-4000)));
    child.on('error', (error) => end(error.message));
    child.on('close', (code) =>
      end(began ? undefined : (tellingLine(complaint) ?? `it ended at once with code ${code}`)),
    );
  });
}

/** Node ends the story of an error with its own version. */
export function tellingLine(complaint: string): string | undefined {
  const lines = complaint.trim().split('\n');
  return lines.find((line) => /^(tabctl|\w*Error.*?): /.test(line)) ?? (lines.at(-1) || undefined);
}
