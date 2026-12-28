import { homedir } from 'node:os';
import path from 'node:path';
import { firstOf } from './host-file.ts';
import { beganByPs, lineageByPs, helper, output, profileFlags, watcher } from './run.ts';
import type { System } from './system.ts';

const dataFolder = (): string => path.join(homedir(), 'Library/Application Support/Google/Chrome');

const find = (): Promise<string | undefined> =>
  firstOf(
    ['/Applications', path.join(homedir(), 'Applications')].map((folder) => path.join(folder, 'Google Chrome.app')),
  );

export const macos: System = {
  kind: 'macos',
  dataFolder,
  find,
  hostFile: (name) => path.join(dataFolder(), 'NativeMessagingHosts', `${name}.json`),
  async open(at) {
    const app = await find();
    if (!app) throw new Error('Chrome is not installed');
    const usual = at?.data === dataFolder();
    const flags = profileFlags(usual ? { ...(at.folder && { folder: at.folder }) } : at);
    // -g: behind the app in front. -n: a browser that already runs would not get the flags otherwise. It passes them on to
    // the one that runs and ends.
    const done = await output('/usr/bin/open', ['-g', '-n', '-a', app, '--args', ...flags]);
    if (done === undefined) throw new Error(`macOS did not open ${app}`);
  },
  began: beganByPs,
  lineage: (pid) => lineageByPs(pid, beganByPs),
  watchFront: () => watcher('/usr/bin/osascript', ['-l', 'JavaScript', helper('front.macos.js')]),
};
