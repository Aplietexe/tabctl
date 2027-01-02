// Starts real window managers, with settings of their own and not with those of whoever runs this.
import { type ChildProcess, execFile, spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Manager, MANAGERS } from './window-manager.ts';

const KEYS = '/usr/lib/x86_64-linux-gnu/libexec/kglobalacceld';
const COMMANDS: Readonly<Record<Manager, readonly [program: string, ...args: string[]]>> = {
  Openbox: ['openbox', '--sm-disable'],
  Xfwm4: ['dbus-run-session', 'xfwm4', '--compositor=off'],
  // Without that service it has no Alt+Tab.
  KWin: ['dbus-run-session', 'sh', '-c', `${KEYS} & exec kwin_x11`],
};
const PROGRAMS: Readonly<Record<Manager, string>> = { Openbox: 'openbox', Xfwm4: 'xfwm4', KWin: 'kwin_x11' };

let folder: string | undefined;
function settings(): string {
  if (folder) return folder;
  const made = mkdtempSync(path.join(tmpdir(), 'tabctl-managers-'));
  process.once('exit', () => rmSync(made, { recursive: true, force: true }));
  // Where nothing is composited, KWin raises each window that Alt+Tab passes. That would change the order of use.
  writeFileSync(path.join(made, 'kwinrc'), '[TabBox]\nHighlightWindows=false\n');
  return (folder = made);
}

export const isInstalled = (name: Manager): boolean => spawnSync('which', [PROGRAMS[name]]).status === 0;

export interface Running {
  readonly process: ChildProcess;
  isOver(): boolean;
  /** With all that it started. */
  end(): void;
}
export function startManager(name: Manager, env: NodeJS.ProcessEnv): Running {
  const [program, ...args] = COMMANDS[name];
  const all = { ...env, XDG_CONFIG_HOME: settings(), KWIN_COMPOSE: 'N', QT_QPA_PLATFORM: 'xcb' };
  // It leads a group.
  const child = spawn(program, args, { stdio: 'ignore', detached: true, env: all });
  child.on('error', () => {});
  const isOver = (): boolean => child.pid === undefined || child.exitCode !== null || child.signalCode !== null;
  return { process: child, isOver, end: () => isOver() || process.kill(-child.pid!, 'SIGKILL') };
}
/** For a browser: without one no window is ever in front. TABCTL_TEST_WINDOW_MANAGER=KWin takes another one than the usual. */
export async function manages(env: NodeJS.ProcessEnv): Promise<Running> {
  const wanted = process.env['TABCTL_TEST_WINDOW_MANAGER'] ?? 'Openbox';
  const name = MANAGERS.find((one) => one === wanted);
  if (!name) throw Error(`TABCTL_TEST_WINDOW_MANAGER is one of ${MANAGERS.join(', ')}, and not ${wanted}`);
  const running = startManager(name, env);
  // They say so when they are ready for windows.
  const looks = (): Promise<{ stdout: string }> =>
    promisify(execFile)('xprop', ['-root', '_NET_SUPPORTING_WM_CHECK'], { env });
  while (!/0x/.test((await looks()).stdout)) {
    if (running.isOver()) throw Error(`${name} does not run here`);
    await new Promise((next) => setTimeout(next, 20));
  }
  return running;
}
