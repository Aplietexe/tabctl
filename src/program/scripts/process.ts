// All scripts share this process, and its standard input and output are the channel to the browser. Here everything is
// taken out of a script's hands that would end the process, move it, or write into the channel.
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { Readable, Writable } from 'node:stream';
import type { Script } from './script.ts';
import { ToldAlready } from './watched.ts';
import { whose } from './whose.ts';

export function protectProcess(wrote: (text: string) => void): void {
  const out = new Writable({
    // Not split anywhere: each write of a console is one of these.
    write: (chunk: Buffer | string, _, done) => {
      wrote(String(chunk).replace(/\n$/, ''));
      done();
    },
  });
  Object.defineProperty(process, 'stdout', { value: out, configurable: true });
  Object.defineProperty(process, 'stdin', { value: Readable.from([]), configurable: true });
  globalThis.console = new console.Console({ stdout: out, stderr: out });

  forNobody('exit', 'It would end tabctl, with the scripts of everyone. To end yours, return or throw.');
  forNobody('reallyExit', 'It would end tabctl, with the scripts of everyone.');
  forNobody('abort', 'It would end tabctl, with the scripts of everyone.');
  forNobody('chdir', 'Everyone shares the folder. Use whole paths, or give your command a `cwd`.');
  const kill = process.kill.bind(process);
  process.kill = (pid, signal) => {
    if (whose() && signal !== 0 && [process.pid, -process.pid, 0].includes(pid))
      throw new Error('This is the process of tabctl itself, with the scripts of everyone.');
    return kill(pid, signal);
  };
  keepChannelFromCommands();
}

function forNobody(name: 'exit' | 'reallyExit' | 'abort' | 'chdir', why: string): void {
  const real = Reflect.get(process, name) as (...given: unknown[]) => unknown;
  const guarded = (...given: unknown[]): unknown => {
    if (whose()) throw new Error(`process.${name}() is not for scripts. ${why}`);
    return real.apply(process, given);
  };
  Object.defineProperty(process, name, { value: guarded, configurable: true, writable: true });
}

/** A command that gets our input and output would read what the browser says, and write into the answer. */
function keepChannelFromCommands(): void {
  const commands = createRequire(import.meta.url)('node:child_process') as Record<string, unknown>;
  for (const name of ['spawn', 'spawnSync', 'execSync', 'execFileSync', 'fork']) {
    const real = commands[name] as (...given: unknown[]) => unknown;
    commands[name] = (...given: unknown[]) => real(...given.map(withoutChannel));
  }
  syncBuiltinESMExports();
}

function withoutChannel(options: unknown): unknown {
  if (typeof options !== 'object' || options === null || Array.isArray(options) || !('stdio' in options))
    return options;
  const { stdio } = options;
  const asked: unknown[] = Array.isArray(stdio) ? stdio : [stdio, stdio, stdio];
  const ours = (one: unknown, at: number): boolean =>
    one === at || one === process.stdin || one === process.stdout || one === 'inherit';
  return { ...options, stdio: asked.map((one, at) => (at < 2 && ours(one, at) ? ['ignore', 2][at] : one)) };
}

/** Errors that nobody caught. A script is told of its own, wherever they came from, and nothing ends because of them. */
export function catchEverything(noScript: (error: unknown) => void): void {
  const promises = new WeakMap<Promise<unknown>, Script>();
  process.on('uncaughtException', (error) => {
    const script = whose();
    if (script) script.failedAside(error, error);
    else noScript(error);
  });
  process.on('unhandledRejection', (error, promise) => {
    if (error instanceof ToldAlready) return;
    const script = whose();
    if (!script) return noScript(error);
    promises.set(promise, script);
    script.failedAside(promise, error);
  });
  process.on('rejectionHandled', (promise) => promises.get(promise)?.tookCareOf(promise));
}
