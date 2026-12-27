// Copied beside the files with which a test and tabctl speak. The releases of the test call it at the places of cuts.ts. The
// one that people get has nothing of this.
import { appendFileSync, existsSync, renameSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export const fileName = (user: string, place: string, what: string): string =>
  `${user}.${place.replaceAll(' ', '-')}.${what}`;

/** Goes on at once, unless the test wants it to stop here. Then it stands still until the test says so, or for good. */
export async function reached(place: string): Promise<void> {
  const user = userInfo().username;
  const file = (what: string) => path.join(import.meta.dirname, fileName(user, place, what));
  appendFileSync(file('log'), `${process.pid}\n`);
  if (!existsSync(file('halt'))) return;
  writeFileSync(file(`pid-${process.pid}`), String(process.pid));
  try {
    // Only the first one that comes here.
    renameSync(file('halt'), file('taken'));
  } catch {
    return;
  }
  renameSync(file(`pid-${process.pid}`), file('halted'));
  while (!existsSync(file('go'))) await sleep(5);
}
