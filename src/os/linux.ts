import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { type Start, watchFront } from './front-watch.ts';
import { firstOf } from './host-file.ts';
import { helper, lineageByPs, output, profileFlags, startAlone } from './run.ts';
import type { System } from './system.ts';

const dataFolder = (): string =>
  path.join(process.env['XDG_CONFIG_HOME'] || path.join(homedir(), '.config'), 'google-chrome');

const find = (): Promise<string | undefined> => {
  const folders = (process.env['PATH'] || '/usr/bin:/bin').split(':').concat('/usr/bin');
  return firstOf([
    ...['google-chrome-stable', 'google-chrome'].flatMap((name) => folders.map((folder) => path.join(folder, name))),
    '/opt/google/chrome/google-chrome',
  ]);
};

/**
 * Not by the clock, as `ps` says it: Linux counts back from now to when the computer started, so the time of an old
 * process changes when the clock is put right, as after a sleep. This is ms since that start, with a number for which start
 * it was in front.
 */
export function beganByProc(pid: number | 'self'): number | undefined {
  try {
    const [boot = ''] = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').split('-');
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // The name of the program is in brackets and can have anything in it. The time is field 22, in hundredths of a second.
    const ticks = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]);
    return Number.parseInt(boot.slice(0, 5), 16) * 2 ** 32 + ticks * 10;
  } catch {
    return undefined;
  }
}

/** Whoever comes in over SSH has no screen. The person's session knows which one is theirs. */
async function screen(): Promise<Readonly<Record<string, string>>> {
  if (process.env['DISPLAY'] || process.env['WAYLAND_DISPLAY']) return {};
  const lines = (await output('systemctl', ['--user', 'show-environment']))?.split('\n') ?? [];
  const wanted = /^(DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|DBUS_SESSION_BUS_ADDRESS|XDG_RUNTIME_DIR)=(.*)$/;
  return Object.fromEntries(
    lines.flatMap((line) => {
      const found = wanted.exec(line);
      return found?.[1] ? [[found[1], found[2] ?? '']] : [];
    }),
  );
}

const began: System['began'] = async (pid) => beganByProc(pid);

/** In a process of its own: it waits for the X server, and for nothing else. */
const startHelper: Start = (hears, ends) => {
  // Chrome starts this program directly on Linux.
  const args = ['--disable-warning=ExperimentalWarning', helper('front.linux.ts'), String(process.ppid)];
  const one = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  one.unref();
  createInterface({ input: one.stdout }).on('line', hears);
  one.stdin.on('error', () => {});
  one.on('error', ends);
  one.once('close', ends);
  return { reads: (line) => void one.stdin.write(`${line}\n`), ends: () => void one.stdin.end() };
};
const isX11 = !!process.env['DISPLAY'] && !process.env['WAYLAND_DISPLAY'];

export const linux: System = {
  kind: 'linux',
  dataFolder,
  find,
  hostFile: (name) => path.join(dataFolder(), 'NativeMessagingHosts', `${name}.json`),
  async open(at) {
    const program = await find();
    if (!program) throw new Error('Chrome is not installed');
    const usual = at?.data === dataFolder();
    await startAlone(program, profileFlags(usual ? { ...(at.folder && { folder: at.folder }) } : at), await screen());
  },
  began,
  lineage: (pid) => lineageByPs(pid, began),
  ...(isX11 && { watchFront: (extension) => watchFront(extension, startHelper), isFrontKept: true }),
};
