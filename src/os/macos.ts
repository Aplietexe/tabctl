import { homedir } from 'node:os';
import path from 'node:path';
import type { BrowserKind } from '../shared/names.ts';
import { firstOf } from './host-file.ts';
import { beganByPs, lineageByPs, helper, output, profileFlags, watcher } from './run.ts';
import type { System } from './system.ts';

const APPS: Readonly<Record<BrowserKind, string>> = { chrome: 'Google Chrome.app', vivaldi: 'Vivaldi.app' };

const dataFolder = (browser: BrowserKind): string =>
  path.join(homedir(), 'Library/Application Support', { chrome: 'Google/Chrome', vivaldi: 'Vivaldi' }[browser]);

const find = (browser: BrowserKind): Promise<string | undefined> =>
  firstOf(['/Applications', path.join(homedir(), 'Applications')].map((folder) => path.join(folder, APPS[browser])));

const script = (code: string): Promise<string | undefined> =>
  output('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); ${code}`]);

export const macos: System = {
  kind: 'macos',
  dataFolder,
  find,
  hostFile: (browser, name) => path.join(dataFolder(browser), 'NativeMessagingHosts', `${name}.json`),
  async defaultBrowser() {
    const app = await script(
      `ObjC.unwrap($.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString('https://example.com')).path)`,
    );
    if (app?.includes(APPS.chrome)) return 'chrome';
    return app?.includes(APPS.vivaldi) ? 'vivaldi' : undefined;
  },
  async open(browser, at) {
    const app = await find(browser);
    if (!app) throw new Error(`${browser} is not installed`);
    const usual = at?.data === dataFolder(browser);
    const flags = profileFlags(usual ? { ...(at.folder && { folder: at.folder }) } : at);
    // -g: behind the app in front. -n: a browser that already runs would not get the flags otherwise. It passes them on to
    // the one that runs and ends.
    const done = await output('/usr/bin/open', ['-g', '-n', '-a', app, '--args', ...flags]);
    if (done === undefined) throw new Error(`macOS did not open ${app}`);
  },
  began: beganByPs,
  lineage: (pid) => lineageByPs(pid, beganByPs),
  watchFront: (browser) =>
    watcher('/usr/bin/osascript', [
      '-l',
      'JavaScript',
      helper('front.macos.js'),
      { chrome: 'com.google.Chrome', vivaldi: 'com.vivaldi.Vivaldi' }[browser],
    ]),
};
