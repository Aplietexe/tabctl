// The second thread of guard.ts. It stops the first one with Node's debugger, which needs no port and leaves no trace.
import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import type { Debugger } from 'node:inspector';
import { setTimeout as sleep } from 'node:timers/promises';
import { isMainThread, workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import type { JobId } from '../../shared/names.ts';
import { FILE } from './code.ts';

export interface Watch {
  readonly shared: Int32Array;
  readonly said: MessagePort;
  readonly blocked: string;
  readonly limits: Limits;
}
/** In milliseconds of this computer being awake. */
export interface Limits {
  readonly turn: number;
  /** Not even the debugger gets through while a system command holds the thread. After this nothing else helps. */
  readonly hopeless: number;
}
export const LIMITS: Limits = { turn: 10_000, hopeless: 120_000 };
export interface Cut {
  readonly job: JobId;
  readonly line: number;
  readonly forMs: number;
}

export const BEATS = 0;
export const AWAKE = 1;
/** The first thread shows this often that it goes on. Time is counted in these: a clock goes on while the computer sleeps. */
export const BEAT = 250;
/** Between two lines of the script there may be some of Node's or of ours. */
const LOOKS = 500;

if (!isMainThread) await watch(workerData as Watch);

async function watch({ shared, said, blocked, limits }: Watch): Promise<void> {
  const [turn, hopeless] = [Math.ceil(limits.turn / BEAT), Math.ceil(limits.hopeless / BEAT)];
  let last = -1;
  let missed = 0;
  for (;;) {
    Atomics.wait(shared, AWAKE, 0);
    await sleep(BEAT);
    const beats = Atomics.load(shared, BEATS);
    missed = beats === last ? missed + 1 : 0;
    last = beats;
    if (missed === turn) cutOff(({ job, line }) => said.postMessage({ job, line, forMs: missed * BEAT } satisfies Cut));
    if (missed < hopeless) continue;
    writeFileSync(blocked, '', { mode: 0o600 });
    process.kill(process.pid, 'SIGKILL');
  }
}

function cutOff(tell: (where: Pick<Cut, 'job' | 'line'>) => void): void {
  const session = new Session();
  const files = new Map<string, string>();
  let looks = 0;
  session.connectToMainThread();
  session.on('Debugger.scriptParsed', ({ params }) => files.set(params.scriptId, params.url));
  session.on('Debugger.paused', ({ params: { callFrames } }) => {
    const inScript = (frame: Debugger.CallFrame) => files.get(frame.location.scriptId)?.startsWith(FILE);
    const frame = callFrames.find(inScript);
    looks += 1;
    if (!frame && looks < LOOKS) session.post('Debugger.pause');
    if (frame) {
      const { scriptId, lineNumber } = frame.location;
      tell({ job: (files.get(scriptId) ?? '').slice(FILE.length) as JobId, line: lineNumber + 1 });
      session.post('Runtime.terminateExecution');
    }
    session.post('Debugger.resume', () => {
      if (frame || looks >= LOOKS) session.disconnect();
    });
  });
  session.post('Debugger.enable');
  session.post('Debugger.pause');
}
