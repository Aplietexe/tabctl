// One update that is stopped at one place, where one thing dies. Then everything comes back, the same command runs again, and
// what is there now is compared with what was there before. Gives back what is wrong.
import type { Agent, Said } from '../../end-to-end/support/agent.ts';
import { reason, until } from '../../end-to-end/support/wait.ts';
import { run } from '../person.ts';
import type { Ran } from '../person.ts';
import type { Case } from './cuts.ts';
import type { Machine } from './machine.ts';
import type { Pair } from './pair.ts';
import { HIDDEN } from './site.ts';
import type { Site } from './site.ts';

const OLD = '1.0.0';
const NEW = '1.1.0';
const HOLD = 'its scripts wait';
/** No script waits longer for an update, and some time for the way there and back. */
const LONGEST_WAIT = 35_000;
const js = (text: string): string => JSON.stringify(text);

export interface Told {
  readonly wrong: readonly string[];
  /** For whoever reads the table. */
  readonly saw: readonly string[];
}

export async function play(pair: Pair, { place, on, dies }: Case, archive: string, site: Site): Promise<Told> {
  const wrong: string[] = [];
  const saw: string[] = [];
  const is = (right: boolean, what: string, seen: unknown = ''): void => {
    if (!right) wrong.push(`${what}: ${typeof seen === 'string' ? seen : JSON.stringify(seen)}`.trim());
  };
  const { near, far } = pair;
  const there = pair[on];
  const me = `${near.user}-${Date.now()}`;
  const page = `${site.url}/page`;
  const password = `pass word ${me}`;
  const marked = `marked ${me}`;
  const answers: string[] = [];
  const ask = async (agent: Agent, what: Parameters<Agent['ask']>[0]): Promise<Said | undefined> => {
    const said = await agent.tryTo(what);
    answers.push(typeof said === 'string' ? said : said.text);
    return typeof said === 'string' ? undefined : said;
  };
  const ran = (id: string) => `await fetch(${js(`${site.url}/ran?id=${me}-${id}`)});
    return 'ran in ' + process.argv[1].match(/versions.([\\d.]+)/)[1]`;
  const hits = (id: string) => site.hits.filter((hit) => hit.id === `${me}-${id}`);

  // --- before

  await pair.startAgain(page);
  const agent = await pair.agent();
  const work = `await page.goto(${js(page)}); await page.click('#count'); await page.fill('#secret', ${js(password)});
    await secret(${js(marked)}); store.n = 41; store.typed = ${js(password)}; store.does = () => 1;
    page.on('request', () => {}); return 'ready'`;
  const [farTab, nearTab, secretTab] = await Promise.all([
    ask(agent, { code: work, on: 'far' }),
    ask(agent, { code: work, on: 'near' }),
    ask(agent, { code: `await page.goto(${js(page)}); await secret(page); return 'ready'`, on: 'far' }),
  ]);
  // One of the person's keeps as much as one of the agents'.
  const own = await ask(agent, {
    code: `return (await tabs()).find((one) => !one.agents && one.url === ${js(page)}).id`,
    on: 'far',
  });
  const ownTab = await ask(agent, { code: work, tab: own?.rest.trim() ?? '' });
  if (!farTab?.ok || !nearTab?.ok || !secretTab?.ok || !ownTab?.ok)
    return { wrong: ['the start failed', ...answers], saw };

  const long = ask(agent, {
    code: `log('the long one'); await fetch(${js(`${site.url}/ran?id=${me}-began`)}); await sleep(1200); ${ran('long')} + ', the answer of before'`,
    on: 'far',
  });
  await until('the long one to begin', () => hits('began').length);

  // --- the update, and what dies in it

  const sent: Promise<Said | undefined>[] = [];
  let sentAt = 0;
  const sendScripts = async (): Promise<void> => {
    if (sentAt) return;
    if (place === HOLD || far.timesAt(HOLD))
      await until('both machines to hold new scripts', () => pair.machines.every((one) => one.timesAt(HOLD)));
    sentAt = Date.now();
    const before = pair.machines.map((one) => one.timesAt('a script came'));
    sent.push(ask(agent, { code: ran('far'), on: 'far' }), ask(agent, { code: ran('near'), on: 'near' }));
    await until('both to arrive', () =>
      pair.machines.every((one, i) => one.timesAt('a script came') > (before[i] ?? 0)),
    );
  };
  there.stopAt(place);
  far.stopAt(HOLD);
  let first: Ran | undefined;
  let endedAt = Infinity;
  const updating = pair.update(archive).then((end) => {
    first = end;
    endedAt = Date.now();
  });
  /** What the programs do after the switch goes on without the updater. */
  const isOver = () => Date.now() > endedAt + 10_000;
  const isMain = on === 'far' && place === HOLD;
  const atMain = there.standsAt(place, isOver);
  if (!isMain) {
    const waits = await Promise.race([far.standsAt(HOLD, isOver), atMain.then(() => 0)]);
    if (waits) {
      await sendScripts();
      far.goOn(HOLD);
    }
  }
  const pid = await atMain;
  is(pid !== undefined, 'nobody came to this place', first?.text ?? '');
  await sendScripts();

  const isPower = dies === 'power';
  const browserDied = { near: isPower && on === 'near', far: dies === 'browser' || (isPower && on === 'far') };
  switch (dies) {
    case 'updater':
      await pair.killUpdater();
      break;
    case 'whoever is there':
      await run('sudo', ['-n', 'kill', '-KILL', String(pid)]);
      break;
    case 'connection':
      await pair.cutConnections();
      break;
    case 'browser':
      await far.killBrowser();
      break;
    case 'program':
      await far.killProgram();
      break;
    case 'program, and back': {
      const [gone] = await far.programs();
      await far.killProgram();
      await until('the next program', async () => (await far.programs()).some((one) => one.pid !== gone?.pid), 20_000);
      break;
    }
    case 'power':
      await there.powerCut();
  }
  far.goOn(HOLD);
  there.goOn(place);
  for (const one of pair.machines) if (browserDied[one.name]) await one.startBrowser();

  // --- what is said then

  await updating;
  const updaterLives = dies !== 'updater' && !browserDied.near;
  saw.push(updaterLives ? (first?.text.trim() ?? '') : '(the updater was gone)');
  const versionOn = async (one: Machine) => (await one.read('current')).trim();
  const versions = { near: await versionOn(near), far: await versionOn(far) };
  if (updaterLives && first) {
    for (const one of pair.machines)
      if (first.text.includes(`${one.name} has version "${NEW}" now`))
        is(versions[one.name] === NEW, `it says that ${one.name} was updated`, versions);
    if (/^Nothing was updated/m.test(first.text))
      is(versions.near === OLD && versions.far === OLD, 'it says that nothing changed', versions);
    is(first.code === 0 || first.text.trim() !== '', 'it says why it failed');
    is(!/undefined|TypeError|node:internal|Command failed/.test(first.text), 'it is a sentence', first.text);
  }
  const results = await Promise.all(sent);
  for (const [i, id] of (['far', 'near'] as const).entries()) {
    const said = results[i];
    const count = hits(id).length;
    is(count <= 1, `the script that waited on ${id} ran more than once`, String(count));
    // Its harness went away with the machine.
    if (browserDied.near) continue;
    if (!said) is(false, `the script that waited on ${id} has no answer`, answers.at(-1));
    else if (/ran in/.test(said.rest)) is(count === 1, `the script on ${id} says that it ran`, said.text);
    // It was running when its program was killed.
    else if (dies.startsWith('program') && /ended without an answer/.test(said.told)) continue;
    else if (/did not run/.test(said.told)) is(count === 0, `the script on ${id} is said not to have run`, said.text);
    else is(/job-\w+/.test(said.told), `it is not said what became of the script on ${id}`, said.text);
    // One machine is behind until the command runs again.
    if (id === 'far' && versions.near !== versions.far && /did not run\. far has version/.test(said?.told ?? ''))
      continue;
    // Its own connection to there was just being made, and was cut with the others.
    if (id === 'far' && dies === 'connection' && /did not run\. far could not be reached/.test(said?.told ?? ''))
      continue;
    if (!browserDied[id]) is(said?.ok === true, `the script that waited on ${id} ran`, said?.text);
    const late = (hits(id)[0]?.at ?? sentAt) - sentAt;
    if (!browserDied[id]) is(late < LONGEST_WAIT, `the script on ${id} waited too long`, `${late} ms`);
  }
  await long;
  /** Every program and every extension, also where nobody was left to ask for that. */
  const isAllNew = async (one: Machine): Promise<void> => {
    const old = await until(
      `the programs of ${one.name}`,
      async () => {
        const all = await one.programs();
        return all.length > 0 && all.every(({ version }) => version === NEW) && 'none';
      },
      40_000,
    ).catch(reason);
    is(old === 'none', 'a program has another version', old);
    const code = /"service_worker": "([^"/]+)/.exec(await one.read('extension/manifest.json'))?.[1];
    // Its worker sleeps now and then, and the program wakes it.
    const running = await until(`the extension of ${one.name}`, () => one.runningExtension(), 40_000).catch(reason);
    is(running === code, `the browser of ${one.name} runs the extension of another version`, `${running}, not ${code}`);
  };
  for (const one of pair.machines) if (versions[one.name] === NEW) await isAllNew(one);

  // --- the same command again

  const again = await pair.update(archive);
  saw.push(again.text.trim());
  is(again.code === 0, 'the same command does not bring both to the new version', again.text);
  for (const one of pair.machines) {
    is((await versionOn(one)) === NEW, `${one.name} has another version`, await versionOn(one));
    is((await one.read('extension/manifest.json')).includes(`"version": "${NEW}"`), `the extension of ${one.name}`);
    await isAllNew(one);
  }
  const next = await pair.agent();
  const after = await Promise.all(
    pair.machines.map((one) => ask(next, { code: ran(`after-${one.name}`), on: one.name })),
  );
  for (const [i, one] of pair.machines.entries()) {
    is(after[i]?.rest.includes(`ran in ${NEW}`) === true, `a script after it on ${one.name}`, after[i]?.text);
    is(hits(`after-${one.name}`).length === 1, `it ran on ${one.name} once`);
  }

  // --- what was there before

  const look = `return [await page.innerText('#out'), store.n, 'typed' in store, 'does' in store,
    await page.inputValue('#secret'), ${js(marked)}].join(' | ')`;
  for (const [one, tab] of [
    [far, farTab.tab],
    [near, nearTab.tab],
    [far, ownTab.tab],
  ] as const) {
    // The browser gave the person's own tab back, and nobody knows its new number.
    if (tab === ownTab.tab && browserDied.far) continue;
    const said = await ask(next, { code: look, tab });
    const text = said?.text ?? '';
    if (browserDied[one.name]) {
      is(/restart/.test(text) && !/41/.test(said?.rest ?? ''), `a tab of ${one.name} from before the restart`, text);
      saw.push(`${one.name}: ${said?.told.split('\n')[0]}`);
      continue;
    }
    saw.push(`${one.name}: ${said?.told.split('\n').find((line) => line.includes('since')) ?? 'nothing told'}`);
    const [out, n, typed, does] = (said?.rest.trim() ?? '').split(' | ');
    is(out === '1', `the page on ${one.name} is as it was`, text);
    is(
      n === '41' || /What was in `store` is lost: .*"n"/.test(text),
      `\`store\` on ${one.name} is there or is said to be lost`,
      text,
    );
    is(
      typed === 'false' && does === 'false' && /"typed"/.test(text) && /"does"/.test(text),
      `what cannot move from ${one.name} is named`,
      text,
    );
    is(/listening to there has ended/.test(text), `on ${one.name} the end of the listener is told`, text);
  }
  if (!browserDied.far) {
    const said = await ask(next, { code: 'return 1', tab: secretTab.tab });
    is(
      /marked secret/.test(said?.text ?? '') && !said?.text.includes('Shop'),
      'a tab marked secret stays so',
      said?.text,
    );
  }

  const list = await ask(next, { job: 'list', on: 'far' });
  const line = list?.text.split('\n').find((one) => one.includes('the long one')) ?? '';
  const job = /far\/\S*job-\w+/.exec(line)?.[0];
  const collected = job === undefined ? undefined : await ask(next, { job });
  is(hits('long').length <= 1, 'the script that was running ran once');
  is(
    /the answer of before/.test(collected?.text ?? '') || /lost|browser/.test(line),
    'its answer can be collected, or it is said to be lost',
    `${list?.text}\n${collected?.text}`,
  );

  // --- what nobody may find

  for (const text of answers) {
    is(!text.includes(password), 'a password in an answer', text);
    is(!text.includes(marked) || /no longer knows what was marked/.test(text), 'a secret in an answer', text);
  }
  is(!answers.some((text) => text.includes(HIDDEN)), 'text of a page that is marked secret');
  for (const one of pair.machines) {
    const { text } = await run('sudo', ['-n', 'grep', '-rlF', '-e', password, '-e', marked, `${one.home}/.tabctl`]);
    is(text === '', `a password or a secret on the disk of ${one.name}`, text);
    const keepers = async () => (await run('pgrep', ['-u', one.user, '-f', 'update/keeper.ts'])).code !== 0;
    if (!browserDied[one.name])
      is(await until('', keepers, 5_000).then(Boolean, () => false), `a keeper stays on ${one.name}`);
  }
  return { wrong, saw };
}

export const played = (...given: Parameters<typeof play>): Promise<Told> =>
  play(...given).catch((error: unknown) => ({ wrong: [`it broke off: ${reason(error)}`], saw: [] }));
