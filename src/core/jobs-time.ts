// What happens to jobs by itself, and when.
import { holdOver } from './jobs-hold.ts';
import { settle } from './jobs-life.ts';
import { change, reply, statusFor, type Turn } from './jobs-turn.ts';
import { DAY, MINUTE, SECOND, type Time } from './names.ts';

/** A stopped script has this long to say how far it got. */
const LAST_WORDS = 10 * SECOND;
/** The one who stopped it waits a little longer, for the disk. */
export const STOPPED = 15 * SECOND;
/** An interruption can overtake the script that it is about. */
const OVERTAKEN = MINUTE;

interface Plan {
  readonly at: Time;
  readonly act: () => void;
}

function* plansOf<Note, Answer>(turn: Turn<Note, Answer>): Generator<Plan> {
  for (const [id, job] of turn.jobs) {
    const { life, readers, disk } = job;
    for (const reader of readers)
      yield {
        at: reader.until,
        act: () => {
          reply(turn, reader.to, statusFor(id, job, reader.had));
          change(turn, id, { readers: readers.filter(({ to }) => to !== reader.to) });
        },
      };
    if (life.is === 'stopping')
      yield {
        at: life.since + LAST_WORDS,
        act: () => change(turn, id, { life: { is: 'over', how: life.how, at: turn.now } }),
      };
    // What is being written would come back.
    if (life.is === 'over' && disk.is !== 'writing')
      yield {
        at: life.at + DAY,
        act: () => {
          turn.jobs.delete(id);
          turn.orders.push({ do: 'forget', job: id });
        },
      };
  }
  for (const [call, at] of turn.interrupted)
    yield { at: at + OVERTAKEN, act: () => void turn.interrupted.delete(call) };
  const { hold } = turn;
  if (hold.is === 'gathering') yield { at: hold.until, act: () => holdOver(turn, hold) };
  if (hold.is === 'held' || hold.is === 'leaving')
    yield { at: hold.limit, act: () => void (turn.hold = { is: 'off' }) };
}

export function sweep<Note, Answer>(turn: Turn<Note, Answer>): void {
  for (;;) {
    const plan = [...plansOf(turn)].find(({ at }) => at <= turn.now);
    if (!plan) return;
    plan.act();
    settle(turn);
  }
}

export function wakeAt<Note, Answer>(turn: Turn<Note, Answer>): Time | undefined {
  const first = Math.min(...[...plansOf(turn)].map(({ at }) => at));
  return first === Infinity ? undefined : first;
}
