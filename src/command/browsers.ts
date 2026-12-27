import { isThere } from '../os/host-file.ts';
import { allKnown, localState } from '../os/profiles.ts';
import { system } from '../os/system.ts';
import { EXTENSION_ID, NATIVE_HOST } from '../shared/extension-id.ts';
import type { BrowserKind } from '../shared/names.ts';
import { giveAllBack, put } from './kept.ts';
import type { Change } from './kept.ts';
import { programFile } from './launchers.ts';

const BROWSERS: readonly BrowserKind[] = ['chrome', 'vivaldi'];
export const browserLabel: Readonly<Record<BrowserKind, string>> = { chrome: 'Chrome', vivaldi: 'Vivaldi' };

export async function installed(): Promise<readonly BrowserKind[]> {
  const there = await Promise.all(
    BROWSERS.map(async (browser) => !!(await system.find(browser)) || isThere(system.dataFolder(browser))),
  );
  return BROWSERS.filter((_, i) => there[i]);
}

const hostFile = (browser: BrowserKind): Change => ({
  kind: `${browserLabel[browser]}: program`,
  file: system.hostFile(browser, NATIVE_HOST),
  ours: true,
  put: () => {
    const manifest = {
      name: NATIVE_HOST,
      description: 'Lets your agents use this browser.',
      path: programFile(),
      type: 'stdio',
      allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
    };
    return `${JSON.stringify(manifest, null, 2)}\n`;
  },
  take: () => undefined,
});

export async function register(browsers: readonly BrowserKind[]): Promise<void> {
  for (const browser of browsers) {
    await put(hostFile(browser));
    await system.registry?.add(browser, NATIVE_HOST);
  }
}

export async function unregister(): Promise<readonly string[]> {
  for (const browser of BROWSERS) await system.registry?.remove(browser, NATIVE_HOST);
  return giveAllBack(BROWSERS.map(hostFile));
}

export async function withoutExtension(
  browsers: readonly BrowserKind[],
): Promise<ReadonlyMap<BrowserKind, readonly string[]>> {
  const known = await allKnown();
  const missing = await Promise.all(
    browsers.map(async (browser) => {
      const data = system.dataFolder(browser);
      const names = [...((await localState(data))?.names ?? [])];
      const has = (folder: string) => known.some((one) => one.browser === browser && one.folder === folder);
      const left = names.filter(([folder]) => !has(folder)).map(([folder, name]) => name || folder);
      const done = names.length ? left.length === 0 : known.some((one) => one.browser === browser);
      return done ? [] : [[browser, left] as const];
    }),
  );
  return new Map(missing.flat());
}
