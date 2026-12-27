// A new version can come into use without an order to this program: it was only just starting when an update asked who is
// there, or its promise to end had run out. Then it follows by itself, once no script runs.
import { setTimeout as sleep } from 'node:timers/promises';
import { currentVersion } from '../../shared/home.ts';
import { VERSION } from '../../shared/version.ts';
import type { Answer, Ask } from '../../shared/wire.ts';
import { isInstalled } from './repair.ts';

export async function follow(
  ask: (one: Extract<Ask, { ask: 'hold' | 'switch' | 'release' }>) => Promise<Answer>,
  every = 5_000,
): Promise<void> {
  const update = `own-${process.pid}`;
  while (isInstalled()) {
    await sleep(every, undefined, { ref: false });
    const to = await currentVersion();
    if (to === undefined || to === VERSION) continue;
    // No time to wait for running scripts, because new ones would wait as long, again and again.
    const { ok } = await ask({ ask: 'hold', forMs: 0, update });
    // The next program finds out by itself whether the browser has to load the extension again.
    if (ok) await ask({ ask: 'switch', to, reloadExtension: false, update });
    else await ask({ ask: 'release', update });
  }
}
