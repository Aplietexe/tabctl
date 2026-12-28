import { isThere } from '../os/host-file.ts';
import { allKnown, localState } from '../os/profiles.ts';
import { system } from '../os/system.ts';
import { EXTENSION_ID, NATIVE_HOST } from '../shared/extension-id.ts';
import { giveAllBack, put } from './kept.ts';
import type { Change } from './kept.ts';
import { programFile } from './launchers.ts';

export async function installed(): Promise<boolean> {
  return !!(await system.find()) || isThere(system.dataFolder());
}

const hostFile = (): Change => ({
  kind: 'Chrome: program',
  file: system.hostFile(NATIVE_HOST),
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

export async function register(): Promise<void> {
  await put(hostFile());
  await system.registry?.add(NATIVE_HOST);
}

export async function unregister(): Promise<readonly string[]> {
  await system.registry?.remove(NATIVE_HOST);
  return giveAllBack([hostFile()]);
}

export async function withoutExtension(): Promise<readonly string[] | undefined> {
  const known = await allKnown();
  const names = (await localState(system.dataFolder()))?.names;
  if (!names?.size) return known.length ? undefined : [];
  const missing = [...names].filter(([folder]) => !known.some((one) => one.folder === folder));
  return missing.length ? missing.map(([folder, name]) => name || folder) : undefined;
}
