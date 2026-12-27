import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { allKnown, browserName } from '../os/profiles.ts';
import { endLeftover } from '../os/leftover.ts';
import { system } from '../os/system.ts';
import { home, inHome, renameOver } from '../shared/home.ts';
import { allAnnounced } from '../shared/reach.ts';
import { unregister } from './browsers.ts';
import { removeTool } from './harnesses.ts';

export async function remove(): Promise<{ readonly text: string; readonly ok: boolean }> {
  const known = await allKnown();
  // First this, because a browser starts its program again as soon as it ended.
  const refused = [...(await unregister()), ...(await removeTool())];
  await Promise.all((await allAnnounced()).map(({ profile }) => endLeftover(profile, system)));

  // Files that scripts brought are the person's now.
  const files = await readdir(inHome('files')).catch(() => []);
  const all = await readdir(home()).catch(() => []);
  const stays = [...(files.length ? ['files'] : []), ...(refused.length ? ['backup'] : [])];
  const ours = stays.length ? all.filter((name) => !stays.includes(name)).map((name) => inHome(name)) : [home()];
  if (process.platform === 'win32') await removeOnWindows(ours);
  else await Promise.all(ours.map((one) => rm(one, { recursive: true, force: true })));

  const names = known.map((one) => browserName(one, known));
  const lines = [
    'tabctl is removed from this machine.',
    ...refused.map((one) => `This still has the tool in it: ${one}`),
    ...(files.length ? [`Files that scripts brought are still in ${inHome('files')}.`] : []),
    ...(names.length
      ? [
          '',
          'Only the person can do this:',
          `- On the page of extensions, remove tabctl from ${names.join(', ')}. Developer mode can be switched off again.`,
        ]
      : []),
  ];
  return { text: lines.join('\n'), ok: !refused.length };
}

/**
 * Windows does not delete a program that runs, and this one is among them, as are the connectors of open harnesses. But it
 * lets it be moved away, and what is in the folder for passing things goes in the end.
 */
async function removeOnWindows(all: readonly string[]): Promise<void> {
  const away = await mkdtemp(path.join(tmpdir(), 'tabctl-removed-'));
  const programs = await readdir(inHome('node'), { recursive: true, withFileTypes: true }).catch(() => []);
  for (const [i, one] of programs.filter((entry) => entry.isFile()).entries())
    // A scanner for viruses reads a program that has just started, and Node is large.
    await renameOver(path.join(one.parentPath, one.name), path.join(away, `${i}.exe`), 15_000);
  // Whatever else was open was so for a moment: its program has just been ended.
  for (const one of all) await rm(one, { recursive: true, force: true, maxRetries: 20 });
  const cmd = path.join(process.env['SystemRoot'] || 'C:\\Windows', 'System32', 'cmd.exe');
  spawn(cmd, ['/d', '/s', '/c', `"ping -n 4 127.0.0.1 >nul & rmdir /s /q "${away}""`], {
    cwd: tmpdir(),
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    windowsVerbatimArguments: true,
  }).unref();
}
