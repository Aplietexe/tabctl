import { makeFiles } from './files/files.ts';
import { openLogin } from './login/login.ts';
import type { Parts } from './program.ts';
import type { Around } from './seams.ts';
import { openWindows } from './windows/windows.ts';

export function parts(around: Around): Parts {
  const files = makeFiles(around);
  return { files, windows: openWindows(around, files), login: openLogin(around) };
}
