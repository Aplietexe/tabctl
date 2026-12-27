import { randomUUID } from 'node:crypto';
import { FINISH, start, step } from '../core/rollout.ts';
import type { MachineId, Report, RolloutEvent, RolloutOrder, Step } from '../core/rollout.ts';
import { Name } from '../shared/answer.ts';
import type { MachineFact } from '../shared/facts.ts';
import { Lost, NotReached } from '../shared/reach.ts';
import type { Stepped, UpdateStep } from '../shared/wire.ts';

export type Take = (machine: string, step: UpdateStep) => Promise<Stepped>;

type Refusal = Pick<Stepped, 'why' | 'version' | 'running'>;
interface Known {
  /** Had the version before. They take no part, so what runs there does not matter. */
  readonly already: Set<string>;
  readonly refused: Map<string, Refusal>;
}

export async function rollOut(
  machines: readonly string[],
  release: { readonly version: string; readonly sha256: string },
  take: Take,
): Promise<readonly MachineFact[]> {
  const update = randomUUID();
  const steps: Readonly<Record<Step, UpdateStep>> = {
    receive: { do: 'receive', path: '', ...release },
    hold: { do: 'hold', forMs: FINISH, update },
    sure: { do: 'sure', update },
    release: { do: 'release', update },
    switch: { do: 'switch', version: release.version, update },
  };
  const known: Known = { already: new Set(), refused: new Map() };

  const send = async (machine: MachineId, what: Step): Promise<RolloutEvent> => {
    try {
      const got = await take(machine, steps[what]);
      if (got.ok && what === 'receive' && got.version === release.version) {
        known.already.add(machine);
        return { on: 'lost', machine, why: '' };
      }
      if (got.ok) return { on: 'did', machine, step: what };
      known.refused.set(machine, got);
      return { on: 'refused', machine, step: what, why: got.why };
    } catch (error) {
      const why = error instanceof Error ? error.message : 'unknown';
      if (error instanceof Lost || error instanceof NotReached) return { on: 'lost', machine, why };
      known.refused.set(machine, { why });
      return { on: 'refused', machine, step: what, why };
    }
  };

  const report = await new Promise<Report>((done) => {
    let timer: NodeJS.Timeout | undefined;
    const carryOut = (orders: readonly RolloutOrder[]): void => {
      for (const order of orders) {
        if (order.do === 'send') void send(order.machine, order.step).then(tell);
        else clearTimeout(timer);
        if (order.do === 'wake') timer = setTimeout(tell, Math.max(0, order.at - Date.now()), { on: 'time' });
        if (order.do === 'report') done(order.report);
      }
    };
    const tell = (event: RolloutEvent): void => {
      const [next, orders] = step(state, event, Date.now());
      state = next;
      carryOut(orders);
    };
    let [state, first] = start(
      machines.map((name) => name as MachineId),
      Date.now(),
    );
    carryOut(first);
  });
  return factsOf(report, release.version, known);
}

function factsOf(report: Report, version: string, { already, refused }: Known): readonly MachineFact[] {
  const updated = (machine: string): MachineFact => ({
    about: 'machine',
    is: 'updated',
    machine: Name.browser(machine),
    version,
  });
  const behind = (machine: string): MachineFact => {
    if (already.has(machine)) return updated(machine);
    const not = { about: 'machine', is: 'not updated', machine: Name.browser(machine) } as const;
    const got = refused.get(machine);
    if (!got) return { ...not, why: { is: 'off' } };
    return { ...not, why: got.version === version ? { is: 'extension not back' } : { is: 'error', error: got.why } };
  };
  const nothing = { about: 'machine', is: 'nothing updated' } as const;

  if (report.is === 'nothing changed') {
    const { because, off } = report;
    if (!because) return off.map((one) => behind(one.machine));
    const jobs = [...refused].flatMap(([machine, { running = [] }]) =>
      running.map((job) => Name.browser(`${machine}/${job}`)),
    );
    if (jobs.length) return [{ ...nothing, why: { is: 'running', jobs } }];
    const machine = Name.browser(because.machine);
    const got = refused.get(because.machine);
    return [{ ...nothing, why: got ? { is: 'error', machine, error: got.why } : { is: 'too slow', machine } }];
  }
  return [
    ...report.switched.map(updated),
    ...report.behind.map((one) => behind(one.machine)),
    ...report.unknown.map(
      ({ machine }) =>
        ({ about: 'machine', is: 'not updated', machine: Name.browser(machine), why: { is: 'not known' } }) as const,
    ),
  ];
}
