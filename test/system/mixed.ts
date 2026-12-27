// Machines with different versions of tabctl, over real SSH and with real browsers. The older version is a real one: what it
// says and how it switches can no longer be changed. Machines that are behind can list, collect, stop and be updated, in both
// directions. A script for the other version is refused at once.
// On a machine of your own, about 2 minutes:
//   TABCTL_THROWAWAY=1 node test/system/mixed.ts <chrome|vivaldi> <archive of an older release>
import { copyFileSync } from 'node:fs';
import path from 'node:path';
import { otherRelease } from '../harness/releases.ts';
import type { Agent } from '../end-to-end/support/agent.ts';
import { reason, until } from '../end-to-end/support/wait.ts';
import { onlyOnThrowawayMachines } from './person.ts';
import type { Machine } from './updates/machine.ts';
import type { Pair } from './updates/pair.ts';
import { Stage } from './updates/stage.ts';

onlyOnThrowawayMachines();
const [kind = 'chrome', older] = process.argv.slice(2);
if (kind !== 'chrome' && kind !== 'vivaldi') throw Error('chrome or vivaldi?');
if (!older) throw Error('Which older release?');
const NEW = '99.0.0';
const js = (text: string): string => JSON.stringify(text);

const start = Date.now();
let failed = 0;
class Checks {
  readonly #name: string;
  constructor(name: string) {
    this.#name = name;
  }
  readonly is = (right: boolean, what: string, seen: unknown = ''): void => {
    if (!right) failed += 1;
    const time = `${((Date.now() - start) / 1000).toFixed(0)} s`.padStart(6);
    console.log(`${right ? 'ok  ' : 'FAIL'} ${time}  ${this.#name}: ${what}`);
    if (!right) console.log(`        ${typeof seen === 'string' ? seen : JSON.stringify(seen)}`);
  };
}

const stage = await Stage.make(kind, 3);
const { site } = stage;
const page = `${site.url}/page`;
const old = path.join(stage.releases, path.basename(older));
copyFileSync(older, old);
copyFileSync(`${older}.sha256`, `${old}.sha256`);
const next = otherRelease(NEW, stage.releases);
const versionOn = async (one: Machine) => (await one.read('current')).trim();

const ran = (id: string) => `await fetch(${js(`${site.url}/ran?id=${id}`)}); return 'it ran'`;
const hits = (id: string) => site.hits.filter((hit) => hit.id === id).length;

/** One machine is behind. What can they do with each other? `near` asks. */
async function together(
  { is }: Checks,
  pair: Pair,
  before: { readonly job: string; readonly name: string },
): Promise<void> {
  const { near, far } = pair;
  const [here, there] = await Promise.all([versionOn(near), versionOn(far)]);
  is(here !== there, 'the machines have different versions', { here, there });
  const [agent, itsOwn] = await Promise.all([pair.agent(), pair.agent(far)]);

  const refused = await agent.tryTo({ code: ran(`${before.name}-refused`), on: 'far' });
  const text = typeof refused === 'string' ? refused : refused.text;
  // It waits 10 s, in case that machine is just about to switch too.
  is(typeof refused !== 'string' && refused.ms < 15_000, 'a script is refused within seconds', refused);
  is(/did not run/.test(text) && text.includes(here) && text.includes(there), 'and the answer says why', text);
  is(hits(`${before.name}-refused`) === 0, 'it did not run');

  const collected = await agent.ask({ job: before.job });
  is(/the answer of before/.test(collected.text), 'the answer of a job from before can be collected', collected.text);

  const long = itsOwn.tryTo({
    code: `await fetch(${js(`${site.url}/ran?id=${before.name}-long`)}); await sleep(60_000)`,
    on: 'far',
  });
  await until('the long one to run', () => hits(`${before.name}-long`));
  const list = await agent.ask({ job: 'list' });
  const running = list.text.split('\n').find((line) => /far\/\S*job-\w+/.test(line) && /running/i.test(line)) ?? '';
  const job = /far\/\S*job-\w+/.exec(running)?.[0] ?? '';
  is(job !== '', 'a script that runs there is in the list', list.text);
  const stopped = await agent.ask({ stop: job });
  const end = await long;
  is(/stopped/i.test(stopped.text), 'it can be stopped', stopped.text);
  is(/stopped/i.test(typeof end === 'string' ? end : end.text), 'and whoever sent it is told', end);
}

/** A tab with something in it, and a job that is over. */
async function work(
  agent: Agent,
  name: string,
): Promise<{ readonly tab: string; readonly job: string; readonly name: string }> {
  const tab = await agent.ask({
    code: `await page.goto(${js(page)}); await page.click('#count'); await page.fill('#secret', ${js(`a password of ${name}`)});
      await secret(${js(`marked by ${name}`)}); return 'ready'`,
    on: 'far',
  });
  await agent.ask({ code: `log('it began'); await sleep(300); return 'the answer of before'`, on: 'far' });
  const list = await agent.ask({ job: 'list' });
  // The newest is the first.
  const job = /far\/\S*job-\w+/.exec(list.text)?.[0] ?? '';
  return { tab: tab.tab, job, name };
}

/** The same command brings both to the new version, and what was there is there. */
async function allNew(
  { is }: Checks,
  pair: Pair,
  { tab, name }: { readonly tab: string; readonly name: string },
): Promise<void> {
  const { text, code } = await pair.update(next);
  // What the programs say of it is in their logs.
  const logs = () => Promise.all(pair.machines.map((one) => one.does('tail -n 12 .tabctl/log/*.log')));
  is(
    code === 0,
    'the update brings both to the new version',
    code && [text, ...(await logs()).map((log) => log.text)].join('\n'),
  );
  for (const one of pair.machines) {
    is((await versionOn(one)) === NEW, `${one.name} has it`, text);
    const programs = await one.programs();
    is(programs.length > 0 && programs.every(({ version }) => version === NEW), `its program too`, programs);
  }
  const agent = await pair.agent();
  const said = await agent.ask({
    code: `return [await page.innerText('#out'), await page.inputValue('#secret'), ${js(`marked by ${name}`)}].join(' | ')`,
    tab,
  });
  is(/^1 \\| /m.test(said.rest.trim()), 'the tab is as it was', said.text);
  is(!/a password of|marked by/.test(said.text), 'what must stay hidden there does', said.text);
}

const plays: Readonly<Record<string, (pair: Pair, checks: Checks) => Promise<void>>> = {
  async 'the other machine is ahead'(pair, checks) {
    const before = await work(await pair.agent(), 'ahead');
    const { text, code } = await pair.far.does(`exec .tabctl/bin/tabctl update --from ${next}`);
    checks.is(code === 0, 'it was updated by its own person', text);
    await together(checks, pair, before);
    await allNew(checks, pair, before);
  },
  async 'the other machine is behind'(pair, checks) {
    const before = await work(await pair.agent(), 'behind');
    await pair.far.does('mv .ssh/authorized_keys .ssh/off');
    await pair.cutConnections();
    const { text } = await pair.update(next);
    checks.is(/far .*not be reached/.test(text), 'the update says that it could not be reached', text);
    await pair.far.does('mv .ssh/off .ssh/authorized_keys');
    await together(checks, pair, before);
    await allNew(checks, pair, before);
  },
  async 'both are updated while scripts wait'(pair, checks) {
    const agent = await pair.agent();
    const before = await work(agent, 'both');
    const updating = allNew(checks, pair, before);
    await until(
      'the new version to arrive',
      async () => (await pair.far.read(`versions/${NEW}/package.json`)) !== '',
      60_000,
      20,
    );
    const said = await Promise.all(['far', 'near'].map((on) => agent.tryTo({ code: ran(`both-${on}`), on })));
    for (const [i, on] of ['far', 'near'].entries()) {
      const one = said[i];
      checks.is(typeof one === 'object' && /it ran/.test(one.rest), `a script for ${on} runs`, one);
      checks.is(hits(`both-${on}`) === 1, 'once', hits(`both-${on}`));
    }
    await updating;
  },
};

try {
  await stage.setUp(old);
  await Promise.all(
    Object.entries(plays).map(async ([name, play], i) => {
      const checks = new Checks(name);
      const pair = stage.pairs[i];
      if (!pair) return;
      await pair.startAgain(page);
      await play(pair, checks).catch((error: unknown) => checks.is(false, 'it broke off', reason(error)));
    }),
  );
} finally {
  await stage.close();
}
console.log(`${kind}: ${failed ? `${failed} FAIL` : 'all of it works'}`);
process.exit(failed ? 1 : 0);
