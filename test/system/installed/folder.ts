// Chooses a folder in the system's own window for that, which a browser has just opened, with the person's hands.
import { execFile } from 'node:child_process';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { Kind } from '../../end-to-end/support/browser.ts';
import { until } from '../../end-to-end/support/wait.ts';

const run = promisify(execFile);
const helper = (name: string): string => path.join(import.meta.dirname, name);

export async function chooseFolder(kind: Kind, folder: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (process.platform === 'win32') {
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper('folder.windows.ps1')];
    await run('powershell.exe', args, { env: { ...env, TABCTL_FOLDER: folder } });
    return;
  }
  if (process.platform === 'darwin') {
    const bundle = { chrome: 'com.google.Chrome', vivaldi: 'com.vivaldi.Vivaldi' }[kind];
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', helper('folder.macos.js'), folder, bundle]);
    console.log(`        in front: ${stdout.trim()}`);
    return;
  }
  const x = async (...args: readonly string[]): Promise<string> => (await run('xdotool', args, { env })).stdout.trim();
  const search = () => x('search', '--name', 'extension directory');
  const window = await until('the window for choosing a folder', search, 30_000);
  await x('windowactivate', '--sync', window);
  // It opens with the files used last, and takes no path before another place is chosen.
  await x('key', 'alt+Home', 'ctrl+l');
  await x('type', '--delay', '20', `${folder}/`);
  // It looks for names that begin like this, and puts the first one in.
  await sleep(500);
  // Its button "Open". In Vivaldi the window counts as cancelled after the Enter key.
  await x('key', 'Delete', 'alt+o');
}
