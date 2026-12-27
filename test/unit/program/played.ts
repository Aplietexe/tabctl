import { PassThrough } from 'node:stream';
import { Channel, type Passed } from '../../../src/program/channel.ts';
import { Frames, frame } from '../../../src/program/framing.ts';
import type { Json, ToExtension } from '../../../src/shared/channel.ts';

/** The extension's side, played by the test: it sees what a browser would hand over and says what it is told to. */
export function browser() {
  const toProgram = new PassThrough();
  const toExtension = new PassThrough();
  const log: Passed[] = [];
  const channel = new Channel(toProgram, toExtension, (passed) => log.push(passed));
  const heard: ToExtension[] = [];
  const frames = new Frames();
  toExtension.on('data', (piece: Buffer) => {
    for (const text of frames.push(piece)) heard.push(JSON.parse(text));
  });
  const say = (message: Json) => toProgram.write(frame(JSON.stringify(message)));
  let pings = 0;
  /** Everything said so far has been dealt with: messages are taken in turn, and a ping gets its answer. */
  const settled = async () => {
    const ping = ++pings;
    say({ ping });
    while (!heard.some((message) => 'pong' in message && message.pong === ping))
      await new Promise((next) => setImmediate(next));
    heard.pop();
  };
  return { channel, heard, log, toProgram, say, settled };
}
