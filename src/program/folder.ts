import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function inFolder(folder: string, name: string, fill: (file: string) => Promise<void>): Promise<string> {
  const own = path.join(folder, randomUUID());
  await mkdir(own, { mode: 0o700 });
  const file = path.join(own, name);
  await fill(file);
  return file;
}
