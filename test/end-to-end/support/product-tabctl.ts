// The product itself, installed as `tabctl setup` does it but without the internet: Node is the one that runs the tests,
// and 1Password's command is made up.
import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { NODE, OP } from '../../../src/command/pins.ts';
import { EXTENSION_ID, NATIVE_HOST } from '../../../src/shared/extension-id.ts';
import { otherRelease } from '../../harness/releases.ts';
import { throwIn } from './fault.ts';
import type { Place, Product } from './product.ts';
import { plainEnv } from './system.ts';
import { until } from './wait.ts';

const FAKETIME = '/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1';

const GATE = path.join(import.meta.dirname, '../../harness/gate.ts');

const isRunning = (x: unknown): x is { pid: number } => typeof x === 'object' && x !== null && 'pid' in x;
function alive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

/** Unpacks a release and lets it install itself. */
function installFrom(archive: string, folder: string, env: NodeJS.ProcessEnv): void {
  const to = path.join(folder, `.release-${path.basename(archive, '.tar.gz')}`);
  mkdirSync(to, { recursive: true });
  execFileSync('tar', ['-xf', archive, '-C', to]);
  const main = path.join(to, path.basename(archive, '.tar.gz'), 'src/command/main.ts');
  for (const step of ['prepare', 'take-over']) execFileSync(process.execPath, [main, step], { env });
}

export function tabctl(place: Place): Product {
  const { home } = place;
  const folder = path.join(home, '.tabctl');
  const env = { HOME: home, USERPROFILE: home, TABCTL_HOME: folder };
  const all = { ...plainEnv(), ...env };
  for (const [name, { version }] of [['node', NODE] as const, ['op', OP] as const])
    mkdirSync(path.join(folder, name, version), { recursive: true });
  linkOrCopy(process.execPath, path.join(folder, 'node', NODE.version, 'node'));
  const op = place.op.map((word) => `"${word}"`).join(' ');
  writeFileSync(path.join(folder, 'op', OP.version, 'op'), `#!/bin/sh\nexec ${op} "$@"\n`, { mode: 0o755 });
  writeFileSync(path.join(folder, 'login.json'), JSON.stringify({ key: 'ops_made-up' }), { mode: 0o600 });
  const machines: Record<string, readonly string[]> = {};
  const configure = () =>
    writeFileSync(path.join(folder, 'config.json'), JSON.stringify({ name: 'here', machines }), { mode: 0o600 });
  configure();

  const version = '1.0.0';
  installFrom(place.from ?? release(version), folder, all);

  const program = path.join(folder, 'bin/program');
  const errors = path.join(home, 'program-errors.log');
  const starter = path.join(home, 'program.sh');
  const clock = place.clock
    ? `export LD_PRELOAD=${FAKETIME} FAKETIME_TIMESTAMP_FILE="${place.clock}" FAKETIME_NO_CACHE=1\n`
    : '';
  // The browser learns the names of the test site by an option of its own.
  const names = `export NODE_OPTIONS='--import "${pathToFileURL(path.join(import.meta.dirname, 'site/names.mjs')).href}"'\n`;
  writeFileSync(starter, `#!/bin/sh\n${clock}${names}exec "${program}" "$@" 2>>"${errors}"\n`, { mode: 0o755 });

  const gate = path.join(home, 'gate.sh');
  if (place.gate)
    writeFileSync(
      gate,
      `#!/bin/sh
pipes=$(mktemp -d) && mkfifo $pipes/to $pipes/from && exec 3<&0
"${process.execPath}" "${GATE}" "${place.gate}" $pipes/to $pipes/from <&3 &
exec "${starter}" "$@" 3<&- <$pipes/to >$pipes/from
`,
      { mode: 0o755 },
    );

  const programs = (): number[] => {
    const run = path.join(folder, 'run');
    const files = existsSync(run) ? readdirSync(run).filter((file) => file.endsWith('.json')) : [];
    return files
      .map((file): unknown => JSON.parse(readFileSync(path.join(run, file), 'utf8')))
      .filter(isRunning)
      .map(({ pid }) => pid);
  };

  return {
    extension: path.join(folder, 'extension'),
    code: path.join(folder, 'versions', version),
    env,
    command: [path.join(folder, 'bin/tabctl')],
    folder,
    connectTo: (browserFolder) => {
      const hosts = path.join(browserFolder, 'NativeMessagingHosts');
      mkdirSync(hosts, { recursive: true });
      const host = {
        name: NATIVE_HOST,
        description: 'tabctl',
        path: place.gate ? gate : starter,
        type: 'stdio',
        allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
      };
      writeFileSync(path.join(hosts, `${NATIVE_HOST}.json`), JSON.stringify(host));
      return env;
    },
    ready: async () => {
      await until('the program to run', () => programs().some(alive), 30_000);
    },
    connector: () => ({
      command: path.join(folder, 'node/node'),
      args: [path.join(folder, 'connector/mcp.ts')],
      env: all,
    }),
    errors: () => {
      const logs = path.join(folder, 'log');
      const files = existsSync(logs) ? readdirSync(logs).map((file) => path.join(logs, file)) : [];
      const lines = [...files, errors].flatMap((file) =>
        existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [],
      );
      // Node's own words come from fault.ts.
      const fine =
        /^\S+Z (?!error)|^ {2}\S+Z |^Debugger (listening|attached|ending)|^For help, see: \S+(inspector|debugging)$/;
      return lines.filter((line) => !fine.test(line));
    },
    killProgram: () => programs().forEach((pid) => alive(pid) && process.kill(pid, 'SIGKILL')),
    fail: async () => {
      await Promise.all(programs().filter(alive).map(throwIn));
    },
    addMachine: (name, command) => {
      machines[name] = [...command, 'serve'];
      configure();
    },
    update: async ({ extension = false } = {}) => {
      const now = readFileSync(path.join(folder, 'current'), 'utf8').trim();
      const next = release(
        now.replace(/\d+$/, (last) => String(Number(last) + 1)),
        extension,
      );
      return new Promise((done) =>
        execFile(
          path.join(folder, 'bin/tabctl'),
          ['update', '--from', next],
          { env: all, timeout: 90_000 },
          (failed, out, err) => done({ ok: !failed, text: `${out}${err}`.trim() }),
        ),
      );
    },
    version: () => readFileSync(path.join(folder, 'current'), 'utf8').trim(),
    versionInScript: `process.argv[1].match(/versions.([\\d.]+)/)[1]`,
  };
}

function linkOrCopy(from: string, to: string): void {
  try {
    linkSync(from, to);
  } catch {
    execFileSync('cp', [from, to]);
  }
}

/** Made once for all sets that run now: they have the same parent. */
function release(version: string, extensionChanged = false): string {
  const folder = path.join(tmpdir(), `tabctl-tested-${process.ppid}${extensionChanged ? '-changed' : ''}`);
  const archive = path.join(folder, `tabctl-${version}.tar.gz`);
  if (existsSync(archive)) return archive;
  mkdirSync(folder, { recursive: true });
  const made = otherRelease(version, mkdtempSync(path.join(folder, 'new-')), { otherExtension: extensionChanged });
  // Whoever is first, the others find it whole.
  renameSync(`${made}.sha256`, `${archive}.sha256`);
  renameSync(made, archive);
  return archive;
}
