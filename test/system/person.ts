// People made up for a system test: each is a real user of a Linux machine that is thrown away afterwards.
import { spawn } from 'node:child_process';
import type { SpawnOptions } from 'node:child_process';
import { isWsl } from '../../src/os/wsl.ts';

export interface Ran {
  /** Both outputs, as they came. */
  readonly text: string;
  readonly code: number;
}

export interface Person {
  readonly name: string;
  readonly home: string;
  /** Runs a script in the person's own shell, from their home folder. */
  does(script: string, env?: Readonly<Record<string, string>>): Promise<Ran>;
}

export function run(
  program: string,
  args: readonly string[],
  input = '',
  options: Pick<SpawnOptions, 'cwd' | 'env' | 'windowsVerbatimArguments'> = {},
): Promise<Ran> {
  return new Promise((done, failed) => {
    const child = spawn(program, args, { cwd: '/', ...options, stdio: 'pipe', windowsHide: true });
    let text = '';
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding('utf8').on('data', (data: string) => {
        text += data;
      });
    child.on('error', failed);
    child.on('close', (code) => done({ text, code: code ?? 1 }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

export async function sudo(...args: readonly string[]): Promise<string> {
  const { text, code } = await run('sudo', ['-n', ...args]);
  if (code) throw new Error(`sudo ${args.join(' ')}: ${text}`);
  return text;
}

/**
 * These tests make users and connect them, or throw away the browser's folder and the harnesses' files of whoever runs them.
 * A machine that somebody uses is no place for that.
 */
export function onlyOnThrowawayMachines(systems: readonly NodeJS.Platform[] = ['linux']): void {
  if (systems.includes(process.platform) && !isWsl() && process.env['TABCTL_THROWAWAY'] === '1') return;
  throw new Error(`Run this with TABCTL_THROWAWAY=1 on a machine that is thrown away (${systems.join(', ')})`);
}

export async function newPerson(name: string): Promise<Person> {
  await run('sudo', ['-n', 'userdel', '-rf', name]);
  await sudo('useradd', '-m', '-s', '/bin/bash', name);
  const home = `/home/${name}`;
  return {
    name,
    home,
    does(script, env = {}) {
      const given = Object.entries(env).map(([key, value]) => `${key}=${value}`);
      // Not with the shell of the account: some of these people have another one.
      const as = ['-n', '-u', name, '-H', 'env', '-C', home, ...given, 'bash', '-l', '-s'];
      return run('sudo', as, script);
    },
  };
}

export async function forget(person: Person): Promise<void> {
  await run('sudo', ['-n', 'pkill', '-KILL', '-u', person.name]);
  await run('sudo', ['-n', 'userdel', '-rf', person.name]);
}
