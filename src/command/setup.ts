import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { linkTo } from '../connector/link.ts';
import { FINISH } from '../core/rollout.ts';
import { system } from '../os/system.ts';
import { isWsl } from '../os/wsl.ts';
import { machineName, readConfig, writeConfig } from '../shared/config.ts';
import type { Config } from '../shared/config.ts';
import { command, inHome } from '../shared/home.ts';
import type { BrowserKind } from '../shared/names.ts';
import { VERSION } from '../shared/version.ts';
import { installed, register, withoutExtension } from './browsers.ts';
import { addTool } from './harnesses.ts';
import type { Told } from './harnesses.ts';
import { sameExtension } from '../shared/extension-files.ts';
import { prepare, RELEASE, takeOver } from './install.ts';
import { whyNotStarted } from './launchers.ts';
import { saveLoginKey } from './login-key.ts';
import { fromWindows, introduce, parseMachine, reach, windowsAround } from './meet.ts';
import type { Met } from './meet.ts';
import { forPerson } from './person.ts';
import { hold, programs, replaceAll } from './step.ts';

export interface Options {
  readonly name: string | undefined;
  readonly machines: readonly string[];
  readonly browser: BrowserKind | undefined;
  readonly loginKey: boolean;
}

export async function setup(options: Options): Promise<{ readonly text: string; readonly ok: boolean }> {
  const given = options.machines.map(parseMachine);
  if (options.name !== undefined && !machineName(options.name))
    throw new Error(`"${options.name}" cannot be the name of a machine. It has letters, digits, - and _`);

  await prepare();
  const notBack = await useThisVersion();
  const browsers = await installed();
  await register(browsers);
  const notStarted = await whyNotStarted();
  const harnesses = await addTool();
  const vaults = options.loginKey ? await saveLoginKey() : undefined;

  const before = await readConfig();
  const name = options.name ?? before.name;
  const met = await Promise.all(given.filter(([other]) => other !== name).map(([other, way]) => reach(other, way)));
  const around = await windowsAround();
  const reached = [...(around ? [around] : []), ...met].filter(({ why }) => !why);
  const config: Config = {
    ...before,
    name,
    machines: { ...before.machines, ...Object.fromEntries(reached.map((one) => [one.name, one.command])) },
    ...(options.browser && { browser: options.browser }),
    ...(around && !around.why && { start: await startIn(around) }),
  };
  await writeConfig(config);
  const wayHere = given.find(([other]) => other === name)?.[1];
  const strangers =
    given.length || around ? await introduce(config, (from) => (from === around?.name ? fromWindows() : wayHere)) : [];

  const missing = [...met, ...(around ? [around] : [])].filter(({ why }) => why);
  const lines = [
    `tabctl ${VERSION} is installed on ${name}.`,
    ...(notBack ? [`One thing did not work: ${notBack}. Close that browser and open it once.`] : []),
    ...(notStarted === undefined
      ? []
      : [
          `Browsers cannot use it, because its program does not start: ${notStarted}. Unpack tabctl again and run its setup.`,
        ]),
    ...harnesses.map(aboutHarness),
    ...(vaults ? [`Logins: agents can use what is in ${vaults.join(', ') || 'no vault yet'}.`] : []),
    ...reached.map((one) => `${one.name}: connected.`),
    ...missing.map((one) => `${one.name}: not connected. ${one.why}`),
    ...strangers.map((one) => `${one.at} cannot reach ${one.name} by itself. ${one.why}`),
    ...(browsers.length || isWsl()
      ? []
      : ['There is no Chrome and no Vivaldi here. Agents can use those of other machines.']),
    '',
    forPerson({
      kind: system.kind,
      missing: await withoutExtension(browsers),
      extension: inHome('extension'),
      hasLogins: await stat(inHome('login.json')).then(
        () => true,
        () => false,
      ),
      command: command(),
    }),
  ];
  const ok = !notBack && notStarted === undefined && !missing.length && !harnesses.some(({ is }) => is === 'refused');
  return { text: lines.join('\n'), ok };
}

/** Running scripts end first, as in an update. Says which browser did not follow. */
async function useThisVersion(): Promise<string> {
  const running = await programs();
  const sameFiles = await sameExtension(RELEASE);
  if (!running.length || (sameFiles && running.every(({ version }) => version === VERSION))) {
    await takeOver();
    return '';
  }
  const update = randomUUID();
  const { why, running: jobs } = await hold(FINISH, update);
  if (jobs?.length)
    throw new Error(
      `nothing was changed, because scripts are still running. Wait for them or stop them first: ${jobs.join(', ')}`,
    );
  if (why) throw new Error(`nothing was changed, because a browser could not be stopped: ${why}`);
  return replaceAll({ to: VERSION, update, reloadExtension: !sameFiles, takeOver }).catch((error: unknown) => {
    throw new Error(`nothing was changed: ${error instanceof Error ? error.message : 'unknown'}`);
  });
}

async function startIn({ name, command }: Met): Promise<string> {
  const [first = 'chrome'] = await linkTo(name, command).browsers();
  return `${name}/${first}`;
}

function aboutHarness(told: Told): string {
  switch (told.is) {
    case 'ready':
      return `${told.name}: has the tool "browser".`;
    case 'changed':
      return `${told.name}: got the tool "browser". Sessions that are open now have it after a restart.`;
    case 'took the place of another':
      return `${told.name}: got the tool "browser" in place of another one that was also called tabctl. "tabctl setup --remove" puts that back. Sessions that are open now have it after a restart.`;
    case 'missing':
      return `${told.name}: not on this machine. If it is installed later, run this command again.`;
    case 'refused':
      return `${told.name}: ${told.file} was left as it is, because ${told.why}. Repair that and run this again. This has to be in it, in place of any other tool called tabctl:\n${told.add.trim()}`;
  }
}
