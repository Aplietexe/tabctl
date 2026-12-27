// The places in an update where a test stops it, in the order in which they come, and who stands there.
import { pathToFileURL } from 'node:url';
import type { Edit } from '../../harness/releases.ts';

interface Cut {
  readonly file: string;
  /** Stops right before this code. */
  readonly before: string;
  readonly only?: string;
}

const PIECE = 128 * 1024;

/** Every machine passes these. */
const ON_EACH = {
  'half of the archive is there': {
    file: 'src/connector/files.ts',
    before: '        await this.#begun(step.path).handle.write(',
    only: `step.at === ${10 * PIECE}`,
  },
  'the new version has no name yet': {
    file: 'src/command/install.ts',
    before: '  await renameOver(beside, to).catch(',
  },
  'the new version is there': {
    file: 'src/command/step.ts',
    before: "  return '';\n}\n\n/** A version installs itself.",
  },
  'its scripts wait': { file: 'src/command/step.ts', before: '  return { why, running: against.flatMap(' },
  'the order to switch has come': {
    file: 'src/command/step.ts',
    before: "  if ((await versionInUse()) === version) return '';",
  },
  'its program has promised to end': { file: 'src/command/step.ts', before: '    await takeOver(asked + ' },
  'the code of the extension is there': { file: 'src/shared/extension-files.ts', before: '  ready();\n' },
  'the extension is there': { file: 'src/command/install.ts', before: "  await replaceIfOther(inHome('current'), " },
  'the new version is in use': { file: 'src/command/install.ts', before: '  await forgetVersions(before);' },
  'its program begins to end': { file: 'src/program/update/leave.ts', before: '      await this.#around.saved();' },
  'the memory is kept': { file: 'src/program/update/leave.ts', before: '      if (this.#how?.reloadExtension) await' },
  'the next program begins': { file: 'src/program/main.ts', before: '  await announce({\n' },
  'the memory is brought': {
    file: 'src/program/update/keeper.ts',
    before: "    const answer = await talk(next, { ask: 'inherit'",
  },
  /** Only noticed, never stopped. */
  'a script came': { file: 'src/program/shell/jobs.ts', before: '    const { code: text, files, at, waitMs } = ask;' },
} as const satisfies Readonly<Record<string, Cut>>;

export type Place = keyof typeof ON_EACH | `the order to ${'hold' | 'sure' | 'switch'} goes to ${'near' | 'far'}`;

export function editsFor(halt: string): readonly Edit[] {
  const stop = (what: string) => `await (await import('${pathToFileURL(halt).href}')).reached(${what});\n`;
  const each = Object.entries<Cut>(ON_EACH).map(([place, { file, before, only }]) => ({
    file,
    find: before,
    put: `${only ? `if (${only}) ` : ''}${stop(`'${place}'`)}${before}`,
  }));
  const send = '      const got = await take(machine, steps[what]);';
  const updater = {
    file: 'src/command/rollout.ts',
    find: send,
    put: `${stop('`the order to ${what} goes to ${machine}`')}${send}`,
  };
  return [...each, updater];
}

/**
 * Who or what goes away. `power`: of the machine that stands at the place. The others are far. `program, and back`: its
 * browser has started the next one before the update goes on.
 */
export type Victim =
  | 'updater'
  | 'whoever is there'
  | 'connection'
  | 'browser'
  | 'program'
  | 'program, and back'
  | 'power';
export interface Case {
  readonly place: Place;
  readonly on: 'near' | 'far';
  readonly dies: Victim;
}

const PLACES = Object.keys(ON_EACH).filter((place): place is keyof typeof ON_EACH => place !== 'a script came');
/** From here on the program that the test began with has ended. */
const PROGRAM_IS_GONE: readonly string[] = ['the next program begins'];

/** Later, the one that comes back is the new one in any case. */
const CAN_BE_BACK: readonly string[] = PLACES.slice(
  PLACES.indexOf('the new version is there'),
  PLACES.indexOf('its program begins to end'),
);

function onFar(): readonly Case[] {
  const all: readonly Victim[] = [
    'updater',
    'whoever is there',
    'connection',
    'browser',
    'program',
    'program, and back',
    'power',
  ];
  return PLACES.flatMap((place) =>
    all
      .filter((dies) => !dies.startsWith('program') || !PROGRAM_IS_GONE.includes(place))
      .filter((dies) => dies !== 'program, and back' || CAN_BE_BACK.includes(place))
      .map((dies) => ({ place, on: 'far', dies }) as const),
  );
}
/** The machine of the updater. It gets no archive over a connection, and its programs end as those on `far` do. */
function onNear(): readonly Case[] {
  const places = PLACES.slice(PLACES.indexOf('its scripts wait'), PLACES.indexOf('its program begins to end'));
  return places.flatMap((place) =>
    (['updater', 'whoever is there', 'power'] as const).map((dies) => ({ place, on: 'near', dies }) as const),
  );
}
/** Between two machines. */
function between(): readonly Case[] {
  return (['hold', 'sure', 'switch'] as const).flatMap((step) =>
    (['updater', 'connection', 'power'] as const).map(
      (dies) => ({ place: `the order to ${step} goes to far`, on: 'near', dies }) as const,
    ),
  );
}

export const CASES: readonly Case[] = [...onFar(), ...onNear(), ...between()];
export const nameOf = ({ place, on, dies }: Case): string => `${on}: ${place} | ${dies}`;
