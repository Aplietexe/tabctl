// A program that stopped answering stays behind when its browser starts another one. Its file has the number of its
// process, but after a power cut that number can belong to any other program of the person.
import { announced } from '../shared/reach.ts';
import type { Run } from '../shared/reach.ts';
import type { ProfileId } from '../shared/names.ts';
import { beganByProc } from './linux.ts';
import type { System } from './system.ts';

/** The system rounds to seconds, and counts from its own idea of when the computer started. */
const ROUGHLY = 3000;

export async function endLeftover(profile: ProfileId, system: Pick<System, 'began'>): Promise<boolean> {
  const old = await announced(profile);
  if (!old || old.pid === process.pid || !(await isStill(old, system))) return false;
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    try {
      process.kill(old.pid, signal);
    } catch {
      return true;
    }
    for (let i = 0; i < 40; i += 1) {
      await new Promise((later) => setTimeout(later, 50));
      if (!(await isStill(old, system))) return true;
    }
  }
  return false;
}

export async function isStill(old: Run, system: Pick<System, 'began'>): Promise<boolean> {
  try {
    process.kill(old.pid, 0);
  } catch {
    return false; // Asking the system for the time of nothing takes Windows half a second.
  }
  const began = await system.began(old.pid);
  return began !== undefined && Math.abs(began - old.began) <= ROUGHLY;
}

/** Asking Windows would take half a second. */
export const beganNow = (): number =>
  (process.platform === 'linux' && beganByProc('self')) || Math.round(performance.timeOrigin);
