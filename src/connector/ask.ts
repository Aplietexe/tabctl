// What a call of the tool does. mcp.ts loads this file from the version that is current and uses only what is exported
// here: instructions, tool, call, cancel, close.
import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Name } from '../shared/answer.ts';
import { readConfig } from '../shared/config.ts';
import type { Config } from '../shared/config.ts';
import type { Fact } from '../shared/facts.ts';
import { command } from '../shared/home.ts';
import type { JobId, Place, TabId } from '../shared/names.ts';
import { placeIn } from '../shared/names-in.ts';
import { checked, Lost, NotReached } from '../shared/reach.ts';
import { VERSION } from '../shared/version.ts';
import { list, number, object, text } from '../shared/wire-in.ts';
import type { Answer, Ask, AskRun } from '../shared/wire.ts';
import { bringFiles, says, toResult } from './arrive.ts';
import type { Result } from './arrive.ts';
import { sendAll } from './files.ts';
import { parseWish } from './input.ts';
import type { Wish } from './input.ts';
import { closeLinks } from './link.ts';
import type { Reply } from './link.ts';
import { browsersHere } from './local.ts';
import { allMachines, farMachine, notThere, reachable, send, startMachine, within } from './machines.ts';
import type { Far } from './machines.ts';

/** Some harnesses give up on a call after 60 s. */
const LONGEST_CALL = 50_000;
const MARGIN = 1500;
const LONGEST_UPDATE = 45_000;
/** Machines switch within moments of each other. After this, one of them stayed behind. */
const OTHER_VERSION = 10_000;

/** Whoever sent a script that did not run sends it again long before that. */
const SENT_AGAIN = 5_000;

/** Goes back to mcp.ts and comes in again, maybe into the next version of this file. */
interface Pending {
  /** Made before anything is sent, and kept. Whatever happens on the way, this number runs once. */
  readonly job: JobId;
  readonly began: number;
  readonly files?: readonly string[];
  readonly differs?: number;
}
const pending = object<
  { readonly job: string; readonly began: number },
  { readonly files: readonly string[]; readonly differs: number }
>({ job: text, began: number }, { files: list(text), differs: number });

/**
 * Harnesses show this and the tool's name, and the guide only once the agent asks for the tool. Without it, agents that also
 * have another tool for browsers take that one.
 */
export const instructions = (): string =>
  "For web pages: the person's own signed-in Chrome, with open tabs, forms, files and localhost.";

export async function tool(): Promise<object> {
  const guide = await readFile(new URL('guide.txt', import.meta.url), 'utf8');
  const config = await readConfig();
  const browser = config.start ? 'chrome' : ((await browsersHere())[0] ?? 'chrome');
  const here = `${startMachine(config)}/${browser}`;
  const word = (description: string) => ({ type: 'string', description });
  return {
    name: 'browser',
    description: guide.trim().replaceAll('HERE', here),
    inputSchema: {
      type: 'object',
      properties: {
        code: word('The script: the body of an async function'),
        tab: word(`The tab to continue in, such as "${here}:812". Leave out to start in a new one`),
        on: word(`Where to start, such as "${here}". Machines: ${allMachines(config).join(', ')}`),
        files: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Files or folders on this machine for the script, which finds their paths in files[0], files[1]…',
        },
        job: word(`A job to collect the rest of, such as "${here}/job-57ab", or "list" for the recent ones`),
        stop: word('A job to end'),
      },
    },
  };
}

const calls = new Map<string, string>();
const cancelled = new Set<string>();
/** What took longer than a call may. It goes on, and `job` finds it here. */
const unfinished = new Map<string, { work: Promise<Answer>; progress: Progress }>();

export async function call(
  input: unknown,
  context: { readonly call: string; readonly again?: unknown; readonly waitForCollection?: boolean },
): Promise<Result | { readonly again: Pending }> {
  const before = checked(pending, context.again);
  const state: Pending = before ? { ...before, job: before.job as JobId } : { job: newJob(), began: Date.now() };
  try {
    const config = await readConfig();
    const wish = await parseWish(input, allMachines(config));
    if (wish.do === 'run') return await run(config, wish, state, context.call);
    const answer = await other(config, wish, state.began, context.waitForCollection);
    // The job waits for an update, and nobody knows its number until it is sent to the next version.
    const end = answer.again
      ? waitOrGiveUp(answer, ('place' in wish && wish.place.machine) || startMachine(config), state)
      : { answer };
    return 'again' in end ? end : await toResult(end.answer, 'job' in wish ? wish.job : state.job);
  } catch (error) {
    return toResult(failed(error), state.job);
  } finally {
    calls.delete(context.call);
  }
}

const why = (error: unknown): string => (error instanceof Error ? error.message : 'unknown');
const failed = (error: unknown): Answer => says({ about: 'call', is: 'failed', error: why(error) });

const newJob = (): JobId => {
  const letters = '23456789abcdefghjkmnpqrstuvwxyz';
  return Array.from({ length: 6 }, () => letters[randomInt(letters.length)]).join('') as JobId;
};

type Run = Extract<Wish, { do: 'run' }>;
type End = { readonly answer: Answer } | { readonly again: Pending };
interface Progress {
  doing: Extract<Fact, { is: 'takes longer' }>['what'];
  machine: string;
  browser: string;
}

const reader = (browser: string, job: JobId, had: number) => JSON.stringify([browser, job, had]);

function longer(progress: Progress, id: JobId, had?: number): Answer {
  const machine = Name.browser(progress.machine);
  const job = Name.job(progress.browser, id, had);
  return { ...says({ about: 'call', is: 'takes longer', machine, job, what: progress.doing }), ok: true };
}

async function run(config: Config, wish: Run, state: Pending, id: string): Promise<Result | { again: Pending }> {
  const { tab } = wish;
  if (tab !== undefined && !wish.place.machine && Object.keys(config.machines).length)
    return toResult(await fullNames(config, { ...wish, tab }), state.job);

  const machine = wish.place.machine ?? startMachine(config);
  calls.set(id, machine);
  const progress: Progress = { doing: 'sending files', machine, browser: machine };
  const work = perform(config, machine, wish, state, id, progress);
  const end = await within(work, state.began + LONGEST_CALL - Date.now());
  if (end) return 'again' in end ? end : toResult(end.answer, state.job);

  const at = Name.browser(machine);
  const rest = work.then(
    (late) => ('again' in late ? says({ about: 'machine', is: 'wait', machine: at, why: 'updating' }) : late.answer),
    failed,
  );
  const key = reader(progress.browser, state.job, 0);
  unfinished.set(key, { work: rest, progress });
  // A later reader must check a delivered file again. The agent may have moved it.
  void rest.then((answer) => {
    if (answer.files?.length) unfinished.delete(key);
  });
  return toResult(longer(progress, state.job), state.job);
}

async function perform(
  config: Config,
  machine: string,
  wish: Run,
  state: Pending,
  id: string,
  progress: Progress,
): Promise<End> {
  const far = farMachine(config, machine);
  const left = () => Math.max(1000, state.began + LONGEST_CALL - MARGIN - Date.now());
  let files = state.files ?? wish.files;
  try {
    if (far && !state.files) files = await sendAll(far.link, files, state.job);
  } catch (error) {
    if (error instanceof NotReached) return { answer: await notThere(config, machine, error) };
    return { answer: says({ about: 'call', is: 'files not sent', machine: Name.browser(machine), error: why(error) }) };
  }
  if (cancelled.delete(id)) return { answer: says({ about: 'call', is: 'interrupted before' }) };

  progress.doing = 'waiting';
  const ask = { ask: 'run', version: VERSION, job: state.job, call: id, code: wish.code, files, at: machine } as const;
  const tab = wish.tab === undefined ? {} : { tab: String(wish.tab) };
  let reply: Reply;
  try {
    reply = await sureToRunOnce(far, wish.place, { ...ask, ...tab, waitMs: left() }, left);
  } catch (error) {
    if (error instanceof NotReached) return { answer: await notThere(config, machine, error) };
    if (!(error instanceof Lost)) throw error;
    const job = Name.job(machine, state.job);
    return {
      answer: says({
        about: 'machine',
        is: 'connection broke',
        machine: Name.browser(machine),
        job,
        error: error.message,
      }),
    };
  }
  const { answer, browser } = reply;
  if (browser) progress.browser = `${machine}/${browser}`;
  if (answer.again) return waitOrGiveUp(answer, machine, { ...state, files });
  if (!answer.running) progress.doing = 'fetching files';
  return { answer: await bringFiles(answer, state.job, far) };
}

/**
 * A script that was lost on the way is asked for by its number. Only when nobody there knows the number, it is sent
 * again, under the same number.
 */
async function sureToRunOnce(far: Far | undefined, place: Place, ask: AskRun, left: () => number): Promise<Reply> {
  try {
    return await send(far, place, ask);
  } catch (error) {
    if (!far || !(error instanceof Lost)) throw error;
  }
  try {
    const known = await send(far, place, { ask: 'collect', job: ask.job, had: 0, waitMs: left(), at: ask.at });
    return known.answer.unknownJob ? await send(far, place, { ...ask, waitMs: left() }) : known;
  } catch (error) {
    // This time nothing was sent, but the first time it was.
    throw error instanceof NotReached ? new Lost(error.message) : error;
  }
}

function waitOrGiveUp(answer: Answer, machine: string, state: Pending): End {
  const now = Date.now();
  const at = Name.browser(machine);
  const { version } = answer;
  const { differs = now, ...rest } = state;
  const isOther = version !== undefined && version !== VERSION;
  if (isOther && now - differs > OTHER_VERSION) {
    const versions = { there: version, here: VERSION, running: [], update: command() };
    return { answer: says({ about: 'machine', is: 'other version', machine: at, ...versions }) };
  }
  if (now - state.began < LONGEST_UPDATE) return { again: { ...rest, ...(isOther && { differs }) } };
  const doing = answer.again === 'updating' ? 'updating' : 'browser starting';
  return { answer: says({ about: 'machine', is: 'wait', machine: at, why: doing }) };
}

async function other(
  config: Config,
  wish: Exclude<Wish, { do: 'run' }>,
  began: number,
  waitForCollection = false,
): Promise<Answer> {
  if (wish.do === 'refuse') return says(wish.why);
  const names = wish.place.machine ? [wish.place.machine] : allMachines(config);
  if (wish.do === 'list') return listAll(config, names, wish.place);

  const machine = wish.place.machine ?? startMachine(config);
  const browser = placeIn(wish.place);
  const progress: Progress = { machine, browser: browser || machine, doing: 'waiting' };
  if (wish.do === 'stop' || waitForCollection) return byJob(config, names, wish, began, progress);

  // The position belongs to this reader. Readers at different positions may still be fetching the same file.
  const key = reader(browser, wish.job, wish.had);
  let waiting = unfinished.get(key);
  if (!waiting) {
    const work = byJob(config, names, wish, began, progress).finally(() => unfinished.delete(key));
    waiting = { work, progress };
    unfinished.set(key, waiting);
  }
  const answer = await within(waiting.work, began + LONGEST_CALL - Date.now());
  if (!answer) return longer(waiting.progress, wish.job, wish.had);
  if (unfinished.get(key) === waiting) unfinished.delete(key);
  return answer;
}

async function byJob(
  config: Config,
  names: readonly string[],
  wish: Extract<Wish, { do: 'stop' | 'collect' }>,
  began: number,
  progress: Progress,
): Promise<Answer> {
  const ask = (at: string): Ask =>
    wish.do === 'stop'
      ? { ask: 'stop', job: wish.job, at }
      : { ask: 'collect', job: wish.job, had: wish.had, waitMs: began + LONGEST_CALL - MARGIN - Date.now(), at };
  const notAsked: Fact[] = [];
  let unknown: Answer | undefined;
  for (const name of names) {
    const far = farMachine(config, name);
    try {
      progress.machine = name;
      progress.browser = placeIn({ ...wish.place, machine: name });
      const { answer, browser } = await send(far, wish.place, ask(name));
      if (answer.neverRan && Date.now() - began > SENT_AGAIN) {
        return says({ about: 'job', is: 'never ran', job: Name.job(progress.browser, wish.job) });
      }
      if (!answer.unknownJob) {
        if (browser) progress.browser = `${name}/${browser}`;
        if (!answer.running) progress.doing = 'fetching files';
        return await bringFiles(answer, wish.job, far);
      }
      unknown = answer;
    } catch (error) {
      if (!(error instanceof NotReached || error instanceof Lost)) throw error;
      notAsked.push({ about: 'call', is: 'not asked', machine: Name.browser(name), error: error.message });
    }
  }
  return { ok: false, parts: [...(unknown?.parts ?? []), ...says(...notAsked).parts] };
}

async function listAll(config: Config, names: readonly string[], place: Place): Promise<Answer> {
  const lists = await Promise.all(
    names.map(async (name) => {
      try {
        return (await send(farMachine(config, name), place, { ask: 'list', at: name })).answer.parts;
      } catch (error) {
        return says({ about: 'call', is: 'not asked', machine: Name.browser(name), error: why(error) }).parts;
      }
    }),
  );
  const parts = lists.flat();
  return { ok: true, parts: parts.length ? parts : says({ about: 'job', is: 'list', jobs: [] }).parts };
}

/** A number alone could be a tab on any machine, and a script never runs in a tab that was only guessed. */
async function fullNames(config: Config, { place, tab }: Run & { readonly tab: TabId }): Promise<Answer> {
  const wanted = [place.browser, place.profile].filter(Boolean).join('/');
  const asked = wanted ? `${wanted}:${tab}` : String(tab);
  const all = await reachable(config, allMachines(config));
  const fits = all.filter((name) => `${name.slice(name.indexOf('/') + 1)}/`.startsWith(wanted));
  if (!fits.length)
    return says({ about: 'machine', is: 'no such browser', asked, browsers: all.map((name) => Name.browser(name)) });
  const browsers = fits.map((name) => Name.tab(name, tab));
  return says({ about: 'machine', is: 'several browsers', asked, browsers });
}

export async function cancel(id: string): Promise<void> {
  const machine = calls.get(id);
  if (machine === undefined) return;
  cancelled.add(id);
  const config = await readConfig();
  await send(farMachine(config, machine), {}, { ask: 'interrupt', call: id }).catch(() => {});
}

export async function close(): Promise<void> {
  await Promise.allSettled([...unfinished.values()].map(({ work }) => work));
  closeLinks();
}
