import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import * as own from '../connector/ask.ts';
import { currentVersion, versionFolder } from '../shared/home.ts';
import { VERSION } from '../shared/version.ts';

/** A script that waits for an update runs in the new version, and only that one can send it there. */
async function inUse(): Promise<Pick<typeof own, 'call' | 'cancel'>> {
  const version = (await currentVersion()) ?? VERSION;
  if (version === VERSION) return own;
  return import(pathToFileURL(path.join(versionFolder(version), 'src/connector/ask.ts')).href) as Promise<typeof own>;
}

export async function script(input: object): Promise<{ readonly text: string; readonly ok: boolean }> {
  const id = `shell-${process.pid}-${Date.now()}`;
  process.once('SIGINT', () => {
    void inUse()
      .then(({ cancel }) => cancel(id))
      .finally(() => process.exit(130));
  });
  let again: unknown;
  for (;;) {
    const { call } = again === undefined ? own : await inUse();
    // The shell exits after printing the answer. A file being collected cannot keep coming in the background.
    const result = await call(input, { call: id, waitForCollection: true, ...(again !== undefined && { again }) });
    if (!('again' in result)) {
      const text = result.content.map((one) => (one.type === 'text' ? one.text : `(a picture, ${one.mimeType})`));
      return { text: text.join('\n'), ok: !result.isError };
    }
    again = result.again;
    await sleep(300);
  }
}
