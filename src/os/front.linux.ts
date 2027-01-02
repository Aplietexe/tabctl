// Keeps the keyboard in the person's app on X11 (front-helper.ts), in a process of its own that waits for the X server.
// Started with the process ID of the browser.
import { existsSync, readSync, writeSync } from 'node:fs';
import { Helper } from './front-helper.ts';
import * as x from './x11.ts';

const helper = new Helper(x, {
  browser: Number(process.argv[2]),
  own: process.pid,
  isRunning: (id) => existsSync(`/proc/${id}`),
  says: (line) => void writeSync(1, `${line}\n`),
});
const bytes = Buffer.alloc(4096);
let rest = '';
for (;;) {
  if (!x.waits(helper.looks() ?? -1)) continue;
  const count = readSync(0, bytes);
  if (!count) break;
  const lines = (rest + bytes.toString('utf8', 0, count)).split('\n');
  rest = lines.pop()!;
  for (const line of lines) helper.reads(line);
}
helper.ends();
