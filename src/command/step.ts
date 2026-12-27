// The steps of an update on one machine. Which step comes when, over all machines, is decided elsewhere. Until the last
// one, everything goes on in the old version.
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { isThere } from '../os/host-file.ts';
import { allKnown, browserName } from '../os/profiles.ts';
import type { Known } from '../os/profiles.ts';
import { currentVersion, home, inHome, privateFolder, readJson, versionFolder } from '../shared/home.ts';
import { allAnnounced, announced, checked, listens, talk } from '../shared/reach.ts';
import type { Running } from '../shared/reach.ts';
import { object, text } from '../shared/wire-in.ts';
import type { Answer, Ask, Stepped, UpdateStep } from '../shared/wire.ts';
import { sha256, unpack } from './download.ts';
import { sameExtension } from '../shared/extension-files.ts';
import { tellingLine } from './launchers.ts';

const TIME_TO_RETURN = 30_000;

export async function takeStep(step: UpdateStep): Promise<Stepped> {
  let refusal: Refusal = {};
  try {
    refusal = step.do === 'hold' ? await hold(step.forMs, step.update) : { why: await reasonAgainst(step) };
  } catch (error) {
    refusal = { why: error instanceof Error ? error.message : 'unknown' };
  }
  const { why = '', running = [] } = refusal;
  const version = await versionInUse();
  const ok = !why && !running.length;
  return { ok, why, ...(version !== undefined && { version }), ...(running.length && { running }) };
}

function reasonAgainst(step: Exclude<UpdateStep, { do: 'hold' }>): Promise<string> {
  switch (step.do) {
    case 'receive':
      return receive(step.version, step.path, step.sha256);
    case 'sure':
      return askAll({ ask: 'sure', ...of(step.update) });
    case 'release':
      return release(step.update);
    case 'switch':
      return switchTo(step.version, step.update);
  }
}

const of = (update: string | undefined) => (update === undefined ? {} : { update });

/** A browser that did not follow the last update keeps its old version, until the next update takes it along. */
async function versionInUse(): Promise<string | undefined> {
  const current = await currentVersion();
  return (await programs()).find(({ version }) => version !== current)?.version ?? current;
}

async function receive(version: string, archive: string, hash: string): Promise<string> {
  if ((await currentVersion()) === version) return '';
  if (sha256(await readFile(archive)) !== hash) return 'the archive did not arrive as it was sent';
  await privateFolder(inHome('versions'));
  const folder = await mkdtemp(inHome('versions', '.unpacked-'));
  try {
    await unpack(archive, folder);
    const [name = ''] = await readdir(folder);
    const release = path.join(folder, name);
    // It puts itself in the folder of the version that it says it is.
    const says = checked(object({ version: text }), await readJson(path.join(release, 'package.json')));
    if (says?.version !== version) return `the archive is not version ${version}`;
    await inVersion(release, 'prepare');
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  return '';
}

/** A version installs itself. This one only starts it. */
function inVersion(folder: string, ...command: readonly ['prepare'] | readonly ['take-over', string]): Promise<void> {
  const main = path.join(folder, 'src', 'command', 'main.ts');
  const env = { ...process.env, TABCTL_HOME: home() };
  return new Promise((done, failed) => {
    execFile(process.execPath, [main, ...command], { env, windowsHide: true }, (error, _, stderr) => {
      if (!error) return done();
      const said = tellingLine(stderr)?.replace(/^tabctl: /, '');
      const how = error.signal ? 'the new version was ended while it was put in place' : error.message;
      failed(new Error(said || how));
    });
  });
}

export async function programs(): Promise<readonly Running[]> {
  const all = await allAnnounced();
  const there = await Promise.all(all.map(listens));
  return all.filter((_, i) => there[i]);
}

function nameOf({ profile, browser }: Running, known: readonly Known[]): string {
  const one = known.find((other) => other.profile === profile);
  return one ? browserName(one, known) : browser;
}

const reasonOf = ({ parts }: Answer): string =>
  parts.map((part) => ('line' in part ? part.line : part.text)).join(' ') || 'it refused';

async function askAll(ask: Ask): Promise<string> {
  const answers = await Promise.all(
    (await programs()).map(async (program) => {
      try {
        const answer = await talk(program, ask);
        return answer.ok ? '' : reasonOf(answer);
      } catch (error) {
        return error instanceof Error ? error.message : 'unknown';
      }
    }),
  );
  return answers.filter(Boolean).join(' ');
}

interface Refusal {
  readonly why?: string;
  readonly running?: readonly string[];
}

let releases = 0;

function release(update: string | undefined): Promise<string> {
  releases += 1;
  return askAll({ ask: 'release', ...of(update) });
}

/** New scripts wait from here on, in all browsers or in none. */
export async function hold(forMs: number, update: string | undefined): Promise<Refusal> {
  const before = releases;
  const ask = { ask: 'hold', forMs, ...of(update) } as const;
  const [all, known] = await Promise.all([programs(), allKnown()]);
  const answers = await Promise.allSettled(all.map((program) => talk(program, ask)));
  const against = answers.flatMap((one, i): readonly Refusal[] => {
    if (one.status === 'rejected')
      return [{ why: String(one.reason instanceof Error ? one.reason.message : one.reason) }];
    const { ok, parts } = one.value;
    const browser = all[i] && nameOf(all[i], known);
    const running = parts.flatMap((part) => ('line' in part ? [`${browser}/${part.line}`] : []));
    return ok ? [] : [running.length ? { running } : { why: reasonOf(one.value) }];
  });
  // An order to release can overtake this one on its way to a program.
  if (against.length || releases !== before) await release(update);
  const why = against.flatMap((one) => one.why ?? []).join(' ');
  return { why, running: against.flatMap((one) => one.running ?? []) };
}

async function switchTo(version: string, update: string | undefined): Promise<string> {
  if ((await versionInUse()) === version) return '';
  const release = versionFolder(version);
  if (!(await isThere(release))) throw new Error(`version ${version} has not arrived here`);
  // Its files are there and a browser did not follow. Whether that one has the extension of now is not known.
  const again = (await currentVersion()) === version;
  const takeOver = (until: number) => inVersion(release, 'take-over', String(until));
  return replaceAll({
    to: version,
    update,
    reloadExtension: again || !(await sameExtension(release)),
    takeOver,
    stays: (program) => again && program.version === version,
  });
}

interface Replacement {
  readonly to: string;
  readonly update: string | undefined;
  readonly reloadExtension: boolean;
  readonly takeOver: (until: number) => Promise<unknown>;
  readonly stays?: (program: Running) => boolean;
}

/** For the way of an answer, and for a computer that is busy. */
const SPARE = 1000;
const LONGEST = 60_000;

/**
 * All programs promise to end, then the new version is put in place, and each ends when it sees that. So whoever does this
 * can go away at any moment, and every program works on in the old version or in the new one. Throws if nothing was changed,
 * and otherwise says which browser did not follow.
 */
export async function replaceAll({ to, update, reloadExtension, takeOver, stays }: Replacement): Promise<string> {
  const all = await programs();
  const old = all.filter((program) => !stays?.(program));
  const asked = Date.now();
  const promise = { ask: 'switch', to, reloadExtension, ...of(update) } as const;
  const answers = await Promise.allSettled(old.map((program) => talk(program, promise)));
  const against = answers.map((one) => {
    if (one.status === 'fulfilled' && one.value.ok) return '';
    const why =
      one.status === 'fulfilled' ? reasonOf(one.value) : one.reason instanceof Error ? one.reason.message : 'unknown';
    return `did not switch: ${why}`;
  });
  const known = await allKnown();
  const inWords = (of: readonly Running[], what: readonly string[]) =>
    of.flatMap((program, i) => (what[i] ? [`${nameOf(program, known)} ${what[i]}`] : [])).join('. ');
  if (against.some(Boolean)) {
    await release(update);
    throw new Error(inWords(old, against));
  }

  const left = answers.flatMap((one) => (one.status === 'fulfilled' ? (one.value.leftMs ?? []) : []));
  try {
    await takeOver(asked + Math.min(LONGEST, ...left) - SPARE);
  } catch (error) {
    if ((await currentVersion()) !== to) {
      await release(update);
      throw error;
    }
    // It is in use, and only what comes after that failed, such as removing an old one.
  }
  await Promise.all(
    all.filter((program) => stays?.(program)).map((program) => talk(program, { ask: 'release', ...of(update) })),
  );
  // Started since then, so it was not asked. It follows by itself (src/program/update/follow.ts).
  const late = (await programs()).filter(({ key, version }) => version !== to && all.every((one) => one.key !== key));
  const behind = [...old, ...late];
  return inWords(behind, await Promise.all(behind.map((program) => followed(program, to))));
}

async function followed(old: Running, to: string): Promise<string> {
  for (const until = Date.now() + TIME_TO_RETURN; Date.now() < until; await sleep(100)) {
    const next = await announced(old.profile);
    if (!next) return '';
    if (next.key !== old.key && next.version === to && (await listens(next))) return '';
  }
  return 'did not come back';
}
