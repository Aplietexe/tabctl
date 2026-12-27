// The jobs of a browser that is closed, listed as its program would list them if it were opened. Nothing is changed.
import { start } from '../../core/jobs-saved.ts';
import type { ProfileId } from '../../shared/names.ts';
import type { Answer } from '../../shared/wire.ts';
import { parsers } from '../kept.ts';
import { listed } from './answers.ts';
import { Disk } from './disk.ts';

export async function listKept(profile: ProfileId, at: string): Promise<Answer> {
  const [state] = start(await new Disk(profile, () => {}).jobs(), parsers, Date.now());
  return listed(state, at, () => []);
}
