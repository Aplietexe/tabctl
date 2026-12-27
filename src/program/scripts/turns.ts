// Every piece of a script's code begins in a turn of its own, with nothing of anybody else in it. When a script never
// pauses, the turn it is in is cut off, and with it all promises that were about to go on in that turn. Node ends
// altogether when that happens inside its timers. A message from ourselves is a place where it does no harm.
import { MessageChannel } from 'node:worker_threads';

const waiting: (() => void)[] = [];
const { port1: here, port2: there } = new MessageChannel();
here.on('message', () => {
  const next = waiting.shift();
  if (!waiting.length) here.unref();
  next?.();
});
here.unref();

/** One after another, in the order they were asked for. */
export function turn(run: () => void): void {
  waiting.push(run);
  here.ref();
  there.postMessage(undefined);
}
