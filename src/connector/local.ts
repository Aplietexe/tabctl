import { setTimeout as sleep } from 'node:timers/promises';
import { isStill } from '../os/leftover.ts';
import { allKnown, browserName, localState } from '../os/profiles.ts';
import type { Known } from '../os/profiles.ts';
import { system } from '../os/system.ts';
import { Name } from '../shared/answer.ts';
import { readConfig } from '../shared/config.ts';
import { command, inHome, readText } from '../shared/home.ts';
import { listKept } from '../program/shell/closed.ts';
import type { BrowserKind, JobId, Place, TabId } from '../shared/names.ts';
import { allAnnounced, announced, listens, Lost, NotReached, talk } from '../shared/reach.ts';
import type { Running } from '../shared/reach.ts';
import type { Answer, Ask, AskRun } from '../shared/wire.ts';
import { says } from './arrive.ts';
import { best, exactly } from './choose.ts';
import type { Choice } from './choose.ts';
import type { Reply } from './link.ts';

/** A program that just ended is started again by the extension: after a crash, an update or a restart of the browser. */
const TIME_TO_RETURN = 8000;
/** In a browser that is known to run it always is. A busy computer, or an update that is not over, makes that longer. */
const TIME_TO_RETURN_FOR_SURE = 30_000;
const TIME_TO_OPEN = 30_000;

export function askHere(place: Place, ask: Ask): Promise<Reply> {
  switch (ask.ask) {
    case 'run':
      return run(place, ask);
    case 'collect':
      return byJob(place, ask, ask.job as JobId);
    case 'stop':
      return byJob(place, ask, ask.job as JobId);
    case 'list':
      return list(place, ask);
    case 'interrupt':
      return interrupt(ask);
    case 'version':
    case 'front':
    case 'hold':
    case 'sure':
    case 'release':
    case 'switch':
    case 'inherit':
      return Promise.reject(new Error('only a program can be asked this'));
  }
}

export async function browsersHere(): Promise<readonly string[]> {
  const all = await present();
  const first = await usual({}, all);
  const names = all.map((one) => browserName(one, all));
  const start = first.is === 'one' ? browserName(first.profile, all) : undefined;
  return names.toSorted((a, b) => Number(b === start) - Number(a === start));
}

/** Calls the person interrupted. One can still be on its way to a browser that is just being opened. */
const interrupted = new Set<string>();

async function run(place: Place, ask: AskRun): Promise<Reply> {
  const all = await present();
  const choice = ask.tab === undefined ? await usual(place, all) : exactly(place, all);
  if (choice.is !== 'one') return { answer: notOne(choice, ask, place) };

  const browser = browserName(choice.profile, all);
  const at = `${ask.at}/${browser}`;
  const began = Date.now();
  const until = began + Math.min(ask.waitMs, TIME_TO_OPEN);
  for (let tries = 0; ; tries += 1) {
    const program = await reach(choice.profile, until);
    if (typeof program === 'string') return { answer: notOpened(program, at), browser };
    if (interrupted.has(ask.call)) return { answer: says({ about: 'call', is: 'interrupted before' }), browser };
    const now = { ...ask, at, waitMs: Math.max(1000, ask.waitMs - (Date.now() - began)) };
    try {
      return { answer: await talk(program, now), browser };
    } catch (error) {
      if (error instanceof Lost) return { answer: await afterLoss(choice.profile, now), browser };
      if (!(error instanceof NotReached) || tries > 0) throw error;
    }
  }
}

/** The connection broke before the answer came. The script may have ended with its program, or not even have arrived. */
async function afterLoss(profile: Known, ask: AskRun): Promise<Answer> {
  const program = await returning(profile);
  if (program) {
    const { job, at, waitMs } = ask;
    const answer = await talk(program, { ask: 'collect', job, had: 0, waitMs, at });
    return answer.unknownJob ? talk(program, ask) : answer;
  }
  const job = Name.job(ask.at, ask.job as JobId);
  return says({ about: 'call', is: 'browser closed', browser: Name.browser(ask.at), job });
}

/** A job's number is enough to find it, also after its browser was closed. */
async function byJob(place: Place, ask: Extract<Ask, { ask: 'collect' | 'stop' }>, job: JobId): Promise<Reply> {
  const all = await present();
  const fits = all.filter((one) => exactly(place, [one]).is === 'one');
  const programs = await Promise.all(fits.map(async (one) => ({ one, program: await running(one) })));
  for (const { one, program } of programs) {
    if (!program) continue;
    const browser = browserName(one, all);
    const answer = await talk(program, { ...ask, at: `${ask.at}/${browser}` });
    if (!answer.unknownJob) return { answer, browser };
  }
  for (const { one, program } of programs) {
    if (program || (await readText(inHome('jobs', one.profile, `${job}.json`))) === undefined) continue;
    const browser = browserName(one, all);
    const at = `${ask.at}/${browser}`;
    if (ask.ask === 'stop')
      return { answer: says({ about: 'job', is: 'already over', job: Name.job(at, job) }), browser };
    const opened = await reach(one, Date.now() + TIME_TO_OPEN);
    if (typeof opened === 'string') return { answer: notOpened(opened, at), browser };
    return { answer: await talk(opened, { ...ask, at }), browser };
  }
  const none = says({ about: 'job', is: 'not known', job: Name.job(ask.at, job) });
  return { answer: { ...none, unknownJob: true } };
}

async function list(place: Place, ask: Extract<Ask, { ask: 'list' }>): Promise<Reply> {
  const all = await present();
  const answers = await Promise.all(
    all.map(async (one) => {
      if (exactly(place, [one]).is !== 'one') return undefined;
      const at = `${ask.at}/${browserName(one, all)}`;
      const program = await running(one);
      // It can end at this moment.
      const answer = program && (await talk(program, { ...ask, at }).catch(() => undefined));
      return answer ?? listKept(one.profile, at);
    }),
  );
  return { answer: { ok: true, parts: answers.flatMap((answer) => answer?.parts ?? []) } };
}

async function interrupt(ask: Extract<Ask, { ask: 'interrupt' }>): Promise<Reply> {
  interrupted.add(ask.call);
  const programs = await allAnnounced();
  await Promise.allSettled(programs.map((program) => talk(program, ask)));
  return { answer: { ok: true, parts: [] } };
}

async function present(): Promise<readonly Known[]> {
  const all = await allKnown();
  const states = new Map<string, Awaited<ReturnType<typeof localState>>>();
  for (const { data } of all) if (data !== undefined && !states.has(data)) states.set(data, await localState(data));
  return all.filter(({ data, folder }) => {
    const names = data === undefined ? undefined : states.get(data)?.names;
    return !names || folder === undefined || names.has(folder);
  });
}

async function usual(place: Place, all: readonly Known[]): Promise<Choice> {
  const kinds = new Set(all.map((one) => one.browser));
  const browser = !place.browser && kinds.size > 1 ? await defaultBrowser() : undefined;
  const several = all.length > 1 ? all : [];
  const used = new Map(await Promise.all(several.map(async (one) => [one, await lastUsedAt(one)] as const)));
  return best(place, all, browser, (one) => used.get(one) ?? 0);
}

async function lastUsedAt({ profile, data, folder }: Known): Promise<number> {
  const state = data === undefined ? undefined : await localState(data);
  const program = await announced(profile);
  // One that is busy, or has just ended, is not waited for.
  const asked = program && Promise.race([talk(program, { ask: 'front' }).catch(() => undefined), sleep(500)]);
  const front = (await asked)?.front ?? 0;
  if (state && front < state.writtenAt) return state.lastUsed === folder ? state.writtenAt : 0;
  return front;
}

let asked: { readonly at: number; readonly browser: Promise<BrowserKind | undefined> } | undefined;

/** Asking the system takes a moment, and people do not change it between two calls. */
async function defaultBrowser(): Promise<BrowserKind | undefined> {
  const chosen = (await readConfig()).browser;
  if (chosen) return chosen;
  if (!asked || Date.now() - asked.at > 60_000) asked = { at: Date.now(), browser: system.defaultBrowser() };
  return asked.browser;
}

async function reach(profile: Known, until: number): Promise<Running | string> {
  const back = await returning(profile, until);
  if (back) return back;
  const why = await openOnce(profile);
  return why || ((await arriving(profile, until)) ?? 'the extension did not answer. Is it switched on?');
}

const opening = new Map<string, Promise<string>>();

/** Scripts that wait for the same browser get one window, not one each. Empty when it was opened, otherwise the reason. */
function openOnce(known: Known): Promise<string> {
  const before = opening.get(known.profile);
  if (before) return before;
  const now = system.open(known.browser, known).then(
    () => '',
    (error: unknown) => (error instanceof Error ? error.message : 'unknown'),
  );
  opening.set(known.profile, now);
  void now
    .then((why) => (why ? undefined : arriving(known, Date.now() + TIME_TO_OPEN)))
    .finally(() => opening.delete(known.profile));
  return now;
}

async function running({ profile }: Known): Promise<Running | undefined> {
  const program = await announced(profile);
  return program && (await listens(program)) ? program : undefined;
}

async function returning(known: Known, until = Infinity): Promise<Running | undefined> {
  const start = Date.now();
  let patience: number | undefined;
  for (;;) {
    const program = await running(known);
    if (program) return program;
    const last = await announced(known.profile);
    // Its file goes with a browser that is closed in the ordinary way.
    if (!last) return undefined;
    patience ??= await patienceFor(last);
    if (Date.now() >= Math.min(until, start + patience)) return undefined;
    await sleep(100);
  }
}

async function patienceFor({ browserRun }: Running): Promise<number> {
  if (!browserRun) return TIME_TO_RETURN;
  return (await isStill(browserRun, system)) ? TIME_TO_RETURN_FOR_SURE : 0;
}

async function arriving(known: Known, until: number): Promise<Running | undefined> {
  for (; Date.now() < until; await sleep(100)) {
    const program = await running(known);
    if (program) return program;
  }
  return undefined;
}

const notOpened = (error: string, at: string): Answer =>
  says({ about: 'call', is: 'not opened', browser: Name.browser(at), error });

function notOne(choice: Exclude<Choice, { is: 'one' }>, ask: AskRun, place: Place): Answer {
  const names = choice.names.map((name) => `${ask.at}/${name}`);
  if (!names.length)
    return says({ about: 'call', is: 'no extension yet', machine: Name.browser(ask.at), setup: command() });
  const wanted = [ask.at, place.browser, place.profile].filter(Boolean).join('/');
  const asked = ask.tab === undefined ? wanted : `${wanted}:${ask.tab}`;
  if (choice.is === 'none')
    return says({ about: 'machine', is: 'no such browser', asked, browsers: names.map((name) => Name.browser(name)) });
  const browsers = names.map((name) => Name.tab(name, Number(ask.tab) as TabId));
  return says({ about: 'machine', is: 'several browsers', asked, browsers });
}
