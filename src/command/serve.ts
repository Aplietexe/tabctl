import { forgetOwn, Incoming } from '../connector/files.ts';
import { asLine, eachMessage } from '../connector/lines.ts';
import { askHere, browsersHere } from '../connector/local.ts';
import { checked } from '../shared/reach.ts';
import { number, parseToMachine, record } from '../shared/wire-in.ts';
import type { FromMachine, ToMachine, UpdateStep } from '../shared/wire.ts';
import { meet } from './meet.ts';
import { takeStep } from './step.ts';

export async function serve(): Promise<void> {
  const files = new Incoming();
  const steps: Promise<unknown>[] = [];
  let held: Extract<UpdateStep, { do: 'hold' }> | undefined;
  void forgetOwn().catch(() => {});

  const answer = async (message: ToMachine): Promise<FromMachine> => {
    const { n } = message;
    if ('ask' in message) return { n, ...(await askHere(message.place, message.ask)) };
    if ('file' in message) return { n, file: await files.take(message.file) };
    if ('step' in message) {
      const { step } = message;
      if (step.do === 'hold') held = step;
      if (step.do === 'switch' || step.do === 'release') held = undefined;
      return { n, step: await takeStep(step) };
    }
    if ('meet' in message) return { n, met: (await meet(message.meet)).map(({ name, why }) => ({ name, why })) };
    return { n, browsers: await browsersHere() };
  };

  const take = async (given: unknown): Promise<void> => {
    const n = checked(number, record(given)['n']);
    if (n === undefined) return;
    let reply: FromMachine;
    try {
      const message = parseToMachine(given);
      const work = answer(message);
      if ('step' in message) steps.push(work);
      reply = await work;
    } catch (error) {
      reply = { n, failed: error instanceof Error ? error.message : 'unknown' };
    }
    process.stdout.write(asLine(reply));
  };

  await new Promise<void>((gone) => {
    eachMessage(
      process.stdin,
      (message) => void take(message),
      () => gone(),
    );
    process.stdin.on('end', gone);
    process.stdout.on('error', gone);
  });
  // A connection that breaks in the middle of a switch leaves no machine half switched.
  await Promise.allSettled(steps);
  // Without it, nothing comes of the update here. The scripts that wait can go on at once.
  if (held) await takeStep({ ...held, do: 'release' });
}
