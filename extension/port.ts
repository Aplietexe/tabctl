// The line to the program: the browser starts it, and starts another one when it ends or stops answering.
import type { BrowserEvent, Json, JsonObject, Op, ToExtension, ToProgram } from '../src/shared/channel.ts';

const HOST = 'dev.tabctl.program';
const PING_MS = 5_000;
// Counted in missed answers, not in time: time also passes while a laptop sleeps.
const MISSED = 24;

interface Line {
  readonly port: chrome.runtime.Port;
  readonly parts: Map<number, string[]>;
  events: number;
  pings: number;
  missed: number;
}

let line: Line | null = null;
let carryOut: (op: Op, give: JsonObject) => Promise<Json>;
let ended: () => void;

function say(to: Line, message: ToProgram): void {
  try {
    to.port.postMessage(message);
  } catch {
    // it ended a moment ago, and onDisconnect says so too
  }
}

/** Told to the program that is there now. With none there, nobody needs to know: a new one asks how things are. */
export function tell(event: BrowserEvent): number {
  if (!line) return 0;
  say(line, { event: ++line.events, is: event });
  return line.events;
}

async function answer(to: Line, id: number, op: Op, give: JsonObject): Promise<void> {
  try {
    say(to, { reply: id, result: await carryOut(op, give) });
  } catch (error) {
    say(to, { reply: id, error: error instanceof Error ? error.message : String(error) });
  }
}

function hear(from: Line, message: ToExtension): void {
  if ('pong' in message) from.missed = 0;
  else if ('part' in message) {
    const parts = from.parts.get(message.long) ?? [];
    from.parts.set(message.long, parts);
    parts.push(message.text);
    if (parts.length < message.of) return;
    from.parts.delete(message.long);
    hear(from, JSON.parse(parts.join('')));
  } else void answer(from, message.id, message.op, message.give);
}

function drop(old: Line): void {
  if (line !== old) return;
  line = null;
  ended();
}

export function connect(): void {
  if (line) return;
  const now: Line = {
    port: chrome.runtime.connectNative(HOST),
    parts: new Map(),
    events: 0,
    pings: 0,
    missed: 0,
  };
  line = now;
  now.port.onMessage.addListener((message: ToExtension) => hear(now, message));
  now.port.onDisconnect.addListener(() => {
    // read it, or the browser writes an error into the extension's list
    if (chrome.runtime.lastError) console.log(chrome.runtime.lastError.message);
    drop(now);
    setTimeout(connect, 1_000);
  });
}

function ping(): void {
  if (!line) return;
  if (++line.missed > MISSED) {
    const stuck = line;
    drop(stuck);
    stuck.port.disconnect();
    connect();
  } else say(line, { ping: ++line.pings });
}

export function start(ops: typeof carryOut, onEnd: () => void): void {
  carryOut = ops;
  ended = onEnd;
  connect();
  setInterval(ping, PING_MS);
}
