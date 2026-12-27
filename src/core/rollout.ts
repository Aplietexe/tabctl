// What the updating command decides over all machines: every one that is there switches, or nothing changes anywhere.
//
// Step by step, and each step only once every machine has done the one before: receive the files, hold new scripts, say
// that they still wait, switch. Messages to one machine arrive in the order they were sent in.
//
// A machine whose connection ends is off: it stays behind and the others go on. One that refuses, or is there and says
// nothing, ends the update for all, because its scripts may still run.
import { MINUTE, SECOND, type Time } from './names.ts';

export type MachineId = string & { readonly __machine: never };
export type Step = 'receive' | 'hold' | 'sure' | 'switch' | 'release';

/** For the machine: how long it may let running scripts finish before it refuses. */
export const FINISH = 18 * SECOND;
/** Since the order to hold, until when all of them must have done these. Their scripts wait for 30 s at most, so the order
 *  to switch has 6 s to arrive and to put the new version in place. */
const HELD = 22 * SECOND;
const SURE = 24 * SECOND;
/** A release has some 100 MB. */
const RECEIVED = 10 * MINUTE;
const SWITCHED = MINUTE;
const RELEASED = 5 * SECOND;

type Machine =
  /** The step of this stage was sent. */
  | { readonly is: 'asked' }
  | { readonly is: 'done' }
  | { readonly is: 'behind'; readonly why: string }
  /** It was told to switch, and then nothing was heard of it. */
  | { readonly is: 'unknown'; readonly why: string };

interface Named {
  readonly machine: MachineId;
  readonly why: string;
}
export type Report =
  | {
      readonly is: 'switched';
      readonly switched: readonly MachineId[];
      readonly behind: readonly Named[];
      /** Whether these have switched is not known. */
      readonly unknown: readonly Named[];
    }
  /** `because`: missing if no machine was there. */
  | { readonly is: 'nothing changed'; readonly because?: Named | undefined; readonly off: readonly Named[] };

export type Stage =
  | { readonly is: Exclude<Step, 'release'> }
  | { readonly is: 'release'; readonly because: Named }
  | { readonly is: 'over' };
export interface Rollout {
  readonly stage: Stage;
  /** When this stage must be over. */
  readonly until: Time;
  readonly machines: ReadonlyMap<MachineId, Machine>;
}

export type RolloutEvent =
  | { readonly on: 'did'; readonly machine: MachineId; readonly step: Step }
  | { readonly on: 'refused'; readonly machine: MachineId; readonly step: Step; readonly why: string }
  /** Its connection ended, or there never was one. */
  | { readonly on: 'lost'; readonly machine: MachineId; readonly why: string }
  | { readonly on: 'time' };
export type RolloutOrder =
  | { readonly do: 'send'; readonly machine: MachineId; readonly step: Step }
  | { readonly do: 'wake'; readonly at: Time }
  /** The last order. */
  | { readonly do: 'report'; readonly report: Report };

type Result = readonly [Rollout, readonly RolloutOrder[]];

export function start(machines: readonly MachineId[], now: Time): Result {
  const all = new Map(machines.map((machine) => [machine, { is: 'done' } as const]));
  return enter({ is: 'receive' }, now + RECEIVED, all);
}

export function step(state: Rollout, event: RolloutEvent, now: Time): Result {
  const { stage, until, machines } = state;
  if (stage.is === 'over') return [state, []];
  // Also if we slept and an answer woke us: their scripts have not waited that long. Only news of a switch is never late.
  if (now >= until && (event.on === 'time' || stage.is !== 'switch')) return timeIsUp(state, now);
  if (event.on === 'time') return [state, [{ do: 'wake', at: until }]];

  const { machine } = event;
  // An answer to an earlier step comes late.
  if (event.on !== 'lost' && event.step !== stage.is) return [state, []];
  const was = machines.get(machine)?.is;
  if (was !== 'asked' && !(was === 'done' && event.on === 'lost' && stage.is !== 'switch')) return [state, []];
  if (event.on === 'refused' && stage.is !== 'switch' && stage.is !== 'release')
    return release(machines, { machine, why: event.why }, now);
  return goOn({ ...state, machines: new Map(machines).set(machine, became(event, stage)) }, now);
}

function became(event: Exclude<RolloutEvent, { on: 'time' }>, stage: Stage): Machine {
  if (event.on === 'did') return { is: 'done' };
  // There was nothing to release.
  if (event.on === 'refused' && stage.is === 'release') return { is: 'done' };
  // The order may have arrived before the connection ended.
  return { is: event.on === 'lost' && stage.is === 'switch' ? 'unknown' : 'behind', why: event.why };
}

/** If every machine has answered. */
function goOn(state: Rollout, now: Time): Result {
  const { stage, until, machines } = state;
  if ([...machines.values()].some(({ is }) => is === 'asked')) return [state, []];
  if (stage.is === 'receive') return enter({ is: 'hold' }, now + HELD, machines);
  if (stage.is === 'hold') return enter({ is: 'sure' }, until - HELD + SURE, machines);
  if (stage.is === 'sure') return enter({ is: 'switch' }, now + SWITCHED, machines);
  return report(state);
}

function timeIsUp(state: Rollout, now: Time): Result {
  const { stage, machines } = state;
  const why = 'it did not answer';
  const silent = [...machines].filter(([, { is }]) => is === 'asked').map(([machine]) => machine);
  if (stage.is === 'switch')
    return report({
      ...state,
      machines: new Map([...machines, ...silent.map((one) => [one, { is: 'unknown', why }] as const)]),
    });
  if (stage.is === 'release' || !silent[0]) return report(state);
  return release(machines, { machine: silent[0], why }, now);
}

/** Also to those that have not answered the order to hold: they may get to it later. */
const release = (machines: Rollout['machines'], because: Named, now: Time): Result =>
  enter({ is: 'release', because }, now + RELEASED, machines);

/** Send the step to every machine that is still there. */
function enter(stage: Stage & { is: Step }, until: Time, before: Rollout['machines']): Result {
  const there = [...before].filter(([, { is }]) => is !== 'behind').map(([machine]) => machine);
  const machines = new Map([...before, ...there.map((machine) => [machine, { is: 'asked' }] as const)]);
  if (!there.length) return report({ stage, until, machines });
  const orders = there.map((machine) => ({ do: 'send', machine, step: stage.is }) as const);
  return [{ stage, until, machines }, [...orders, { do: 'wake', at: until }]];
}

function report(state: Rollout): Result {
  const { stage, machines } = state;
  const named = (which: 'behind' | 'unknown') =>
    [...machines].flatMap(([machine, now]) => (now.is === which ? [{ machine, why: now.why }] : []));
  const switched = [...machines].filter(([, { is }]) => is === 'done').map(([machine]) => machine);
  const result: Report =
    stage.is === 'switch'
      ? { is: 'switched', switched, behind: named('behind'), unknown: named('unknown') }
      : { is: 'nothing changed', because: stage.is === 'release' ? stage.because : undefined, off: named('behind') };
  return [{ ...state, stage: { is: 'over' } }, [{ do: 'report', report: result }]];
}
