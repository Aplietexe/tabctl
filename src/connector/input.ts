// What an agent gave the tool, made into something to do. Models leave fields empty instead of out, and copy names with
// their brackets.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Name } from '../shared/answer.ts';
import type { CallFact } from '../shared/facts.ts';
import type { JobId, Place, TabId } from '../shared/names.ts';
import { parseName } from '../shared/names-in.ts';
import { list, record, text } from '../shared/wire-in.ts';

export type Wish =
  | {
      readonly do: 'run';
      readonly place: Place;
      readonly tab?: TabId;
      readonly code: string;
      readonly files: readonly string[];
    }
  | { readonly do: 'collect'; readonly place: Place; readonly job: JobId; readonly had: number }
  | { readonly do: 'stop'; readonly place: Place; readonly job: JobId }
  | { readonly do: 'list'; readonly place: Place }
  | { readonly do: 'refuse'; readonly why: CallFact };

const refuse = (why: CallFact): Wish => ({ do: 'refuse', why });

export async function parseWish(input: unknown, machines: readonly string[]): Promise<Wish> {
  const given = record(input ?? {});
  const word = (field: string): string | undefined => {
    const value = given[field];
    if (typeof value === 'number') return String(value);
    return typeof value === 'string' && value.trim() ? value : undefined;
  };
  const name = (field: string) => parseName(word(field) ?? '', machines);
  const [tab, on, job, stop, code] = [word('tab'), word('on'), word('job'), word('stop'), word('code')];

  const example = `${machines[0] ?? ''}/chrome`;
  const browser = on === undefined ? undefined : name('on');
  if (on !== undefined && browser?.is !== 'browser')
    return refuse({
      about: 'call',
      is: 'no browser name',
      given: on,
      such: Name.browser(example),
      machines: machines.map((name) => Name.browser(name)),
    });
  const place = browser?.place ?? {};

  if (job?.trim() === 'list') return { do: 'list', place };
  for (const [field, wanted] of [['job', job] as const, ['stop', stop] as const]) {
    if (wanted === undefined) continue;
    // Some leave out "job-".
    const found = name(field) ?? parseName(`job-${wanted}`, machines);
    const target = found?.is === 'tab' ? parseName(`job-${wanted.trim()}`, machines) : found;
    if (target?.is !== 'job') return refuse({ about: 'call', is: 'no job name', given: wanted });
    if (field === 'stop') return { do: 'stop', place: target.place, job: target.job };
    return { do: 'collect', place: target.place, job: target.job, had: target.had };
  }

  if (code === undefined) return refuse({ about: 'call', is: 'no script' });
  const target = tab === undefined ? undefined : name('tab');
  if (tab !== undefined && target?.is !== 'tab')
    return refuse({ about: 'call', is: 'no tab name', given: tab, such: Name.tab(example, 812 as TabId) });
  const files = await filesOf(given['files']);
  if (!Array.isArray(files)) return refuse(files);
  if (target?.is !== 'tab') return { do: 'run', place, code, files };
  const both = together(target.place, place, machines[0]);
  if (!both) return refuse({ about: 'call', is: 'two browsers', tab: tab ?? '', on: on ?? '' });
  return { do: 'run', place: both, tab: target.tab, code, files };
}

function together(tab: Place, on: Place, start: string | undefined): Place | undefined {
  const known: Place = on.browser && !on.machine && tab.machine && start ? { ...on, machine: start } : on;
  const differ = (['machine', 'browser', 'profile'] as const).some(
    (part) => tab[part] && known[part] && tab[part].toLowerCase() !== known[part].toLowerCase(),
  );
  return differ ? undefined : { ...known, ...tab };
}

async function filesOf(given: unknown): Promise<string[] | CallFact> {
  let files: readonly string[];
  try {
    files = list(text)(typeof given === 'string' ? [given] : (given ?? []));
  } catch {
    return { about: 'call', is: 'no list of files' };
  }
  const full = files.filter((file) => file.trim()).map((file) => path.resolve(file));
  for (const file of full) {
    const there = await stat(file).catch(() => undefined);
    if (!there) return { about: 'call', is: 'no such file', path: file };
  }
  return full;
}
