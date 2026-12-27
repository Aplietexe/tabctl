// Which profile is which. A program knows its profile by a number that the extension made up once and keeps. Agents call
// it by the name the person gave it, and by every name it had before.
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { inHome, readJson, replaceFile } from '../shared/home.ts';
import type { BrowserKind, ProfileId } from '../shared/names.ts';
import { checked, namesIn, profileId } from '../shared/reach.ts';
import { browserKind, list, object, record, text } from '../shared/wire-in.ts';
import type { Check } from '../shared/wire-in.ts';

export interface Known {
  readonly profile: ProfileId;
  readonly browser: BrowserKind;
  readonly data?: string;
  readonly folder?: string;
  readonly labels: readonly string[];
}

const known: Check<Known> = object(
  { profile: profileId, browser: browserKind, labels: list(text) },
  { data: text, folder: text },
);

interface LocalState {
  /** The folder of the profile whose window was in front last. The browser writes that down up to 10 s later. */
  readonly lastUsed?: string;
  readonly writtenAt: number;
  /** Names by folder. A new profile has none until the browser gives it one. */
  readonly names: ReadonlyMap<string, string>;
}

export async function localState(data: string): Promise<LocalState | undefined> {
  const file = path.join(data, 'Local State');
  const writtenAt = (await stat(file).catch(() => undefined))?.mtimeMs ?? 0;
  const profile = checked(object({ profile: record }), await readJson(file))?.profile;
  const folders = checked(record, profile?.['info_cache']);
  if (!profile || !folders) return undefined;
  const names = Object.entries(folders).map(([folder, about]) => {
    const name = checked(record, about)?.['name'];
    return [folder, typeof name === 'string' ? name : ''] as const;
  });
  const lastUsed = profile['last_used'];
  return { names: new Map(names), writtenAt, ...(typeof lastUsed === 'string' && { lastUsed }) };
}

export interface Place {
  readonly data: string;
  readonly folder: string;
  readonly name: string;
}

export async function findProfile(
  dataFolders: readonly string[],
  id: ProfileId,
  extension: string,
): Promise<Place | undefined> {
  for (const data of dataFolders) {
    const state = await localState(data);
    for (const [folder, name] of state?.names ?? []) {
      if (await holds(path.join(data, folder, 'Local Extension Settings', extension), id))
        return { data, folder, name };
    }
  }
  return undefined;
}

async function holds(storage: string, id: string): Promise<boolean> {
  const files = await readdir(storage).catch(() => []);
  const parts = files.filter((file) => /\.(log|ldb)$/.test(file)).map((file) => path.join(storage, file));
  // The browser may delete one of them while we look.
  const found = await Promise.all(
    parts.map((file) =>
      readFile(file).then(
        (data) => data.includes(id),
        () => false,
      ),
    ),
  );
  return found.includes(true);
}

export async function allKnown(): Promise<readonly Known[]> {
  const files = await namesIn(inHome('profiles'));
  const all = await Promise.all(files.map((file) => readJson(inHome('profiles', file))));
  return all.flatMap((value) => checked(known, value) ?? []).toSorted((a, b) => (a.profile < b.profile ? -1 : 1));
}

export async function remember(profile: ProfileId, browser: BrowserKind, place?: Place): Promise<Known> {
  for (;;) {
    const all = await allKnown();
    const next = named(profile, browser, all, place);
    const before = all.find((one) => one.profile === profile);
    if (JSON.stringify(before) !== JSON.stringify(next))
      await replaceFile(inHome('profiles', `${profile}.json`), JSON.stringify(next));
    // Two programs that start at once can choose the same name. Whoever wrote last sees the other one and gives way.
    const label = next.labels.at(-1);
    const rival = (await allKnown()).some(
      (one) => one.profile !== profile && one.browser === browser && one.labels.at(-1) === label,
    );
    if (!rival) return next;
  }
}

/** Two profiles can have the same name, also over time. The later one gets its folder added, so each name means one. */
function named(profile: ProfileId, browser: BrowserKind, all: readonly Known[], place?: Place): Known {
  const before = all.find((one) => one.profile === profile);
  const folder = place?.folder ?? before?.folder;
  const data = place?.data ?? before?.data;
  const others = all.filter((one) => one.browser === browser && one !== before).flatMap((one) => one.labels);
  const taken = new Set(others.map((label) => label.toLowerCase()));
  const free = (label: string) => !taken.has(label.toLowerCase());
  const fallback = folder ?? profile.slice(0, 6);
  const name = place?.name.replace(/[\s\p{C}]+/gu, ' ').trim() || before?.labels.at(-1) || fallback;
  const label = [name, `${name} (${fallback})`, `${name} (${profile})`].find(free) ?? profile;
  const labels = [...(before?.labels ?? []).filter((one) => one !== label && free(one)), label];
  return { profile, browser, ...(data !== undefined && { data }), ...(folder !== undefined && { folder }), labels };
}

export function browserName(one: Known, all: readonly Known[]): string {
  const several = all.some((other) => other.browser === one.browser && other.profile !== one.profile);
  return several ? `${one.browser}/${one.labels.at(-1) ?? one.profile}` : one.browser;
}
