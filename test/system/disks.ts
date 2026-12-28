// Disks made of files. A copy of such a file is what is on the disk at that moment, which is what a computer finds after
// its power was cut: what a program wrote and did not make sure of is missing.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { until } from '../end-to-end/support/wait.ts';
import { sudo } from './person.ts';

export const KINDS = ['ext4', 'xfs', 'btrfs'] as const;
export type DiskKind = (typeof KINDS)[number];

const MAKE: Readonly<Record<DiskKind, readonly string[]>> = {
  ext4: ['mkfs.ext4', '-q', '-E', 'lazy_itable_init=0,lazy_journal_init=0'],
  xfs: ['mkfs.xfs', '-q'],
  btrfs: ['mkfs.btrfs', '-q'],
};

/** An empty disk that belongs to `owner`, at `at`. */
export async function newDisk(
  file: string,
  at: string,
  kind: DiskKind,
  megabytes: number,
  owner: string,
): Promise<void> {
  await sudo('truncate', '-s', `${megabytes}M`, file);
  await sudo(...MAKE[kind], file);
  await attach(file, at);
  await sudo('chown', owner, at, file);
}

export async function attach(file: string, at: string): Promise<void> {
  await sudo('mkdir', '-p', at);
  // Copies of one disk have the same name inside, and XFS refuses two of those at once.
  const same = (await sudo('blkid', '-o', 'value', '-s', 'TYPE', file)).trim() === 'xfs' ? ',nouuid' : '';
  await sudo('mount', '-o', `loop${same}`, file, at);
}

export async function detach(at: string, stopProcesses?: () => Promise<boolean>): Promise<void> {
  await until(
    `${at} to be free`,
    async () => {
      if (stopProcesses && !(await stopProcesses())) return false;
      await sudo('umount', '-R', at);
      return true;
    },
    40_000,
  );
}

/** A place where a copy of a file takes no time and is of one single moment, whatever is written to it meanwhile. */
export async function newStore(folder: string, owner: string): Promise<string> {
  const store = path.join(folder, 'store');
  mkdirSync(folder, { recursive: true });
  await newDisk(path.join(folder, 'store.img'), store, 'xfs', 20_000, owner);
  return store;
}

export const COPY = ['cp', '--reflink=always'] as const;
