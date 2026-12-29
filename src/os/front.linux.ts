// Chrome asks the X11 window manager for the front with a _NET_ACTIVE_WINDOW client message. A click and Alt+Tab
// change the property without that request. A switch from the taskbar has a different source. No keys are observed.
import { dlopen, getUint64 } from 'node:ffi';
import { readSync, writeSync } from 'node:fs';

const { lib, functions: x } = dlopen('libX11.so.6', {
  XOpenDisplay: { arguments: ['ptr'], return: 'ptr' },
  XConnectionNumber: { arguments: ['ptr'], return: 'i32' },
  XDefaultRootWindow: { arguments: ['ptr'], return: 'u64' },
  XInternAtom: { arguments: ['ptr', 'str', 'i32'], return: 'u64' },
  XSetErrorHandler: { arguments: ['ptr'], return: 'ptr' },
  XGetWindowProperty: {
    arguments: ['ptr', 'u64', 'u64', 'i64', 'i64', 'i32', 'u64', 'ptr', 'ptr', 'ptr', 'ptr', 'ptr'],
    return: 'i32',
  },
  XFree: { arguments: ['ptr'], return: 'i32' },
  XSelectInput: { arguments: ['ptr', 'u64', 'i64'], return: 'i32' },
  XPending: { arguments: ['ptr'], return: 'i32' },
  XNextEvent: { arguments: ['ptr', 'ptr'], return: 'i32' },
  XSendEvent: { arguments: ['ptr', 'u64', 'i32', 'i64', 'ptr'], return: 'i32' },
  XFlush: { arguments: ['ptr'], return: 'i32' },
});
const {
  functions: { poll },
} = dlopen(null, { poll: { arguments: ['ptr', 'u64', 'i32'], return: 'i32' } });

const display = x.XOpenDisplay(null);
if (!display) process.exit(0);
// A window can be gone by the time we ask whose it is.
x.XSetErrorHandler(lib.registerCallback({ arguments: ['ptr', 'ptr'], return: 'i32' }, () => 0));
const root = x.XDefaultRootWindow(display);
const active = x.XInternAtom(display, '_NET_ACTIVE_WINDOW', 0);
const pid = x.XInternAtom(display, '_NET_WM_PID', 0);
const chrome = BigInt(process.argv[2]!);

/** One 32-bit window or process number. Xlib returns these as longs, 64 bits on both Linux builds. */
function property(id: bigint, name: bigint): bigint {
  const type = new BigUint64Array(1);
  const format = new Int32Array(1);
  const count = new BigUint64Array(1);
  const rest = new BigUint64Array(1);
  const data = new BigUint64Array(1);
  if (x.XGetWindowProperty(display, id, name, 0n, 1n, 0, 0n, type, format, count, rest, data) || !data[0]) return 0n;
  const value = format[0] === 32 && count[0] === 1n ? getUint64(data[0]) : 0n;
  x.XFree(data[0]);
  return value;
}

const SUBSTRUCTURE = 1n << 19n;
const REDIRECT = 1n << 20n;
const PROPERTY = 1n << 22n;
const CLIENT_MESSAGE = 33;
const PROPERTY_NOTIFY = 28;
const APPLICATION = 1n;
// A popup can arrive before the browser tells us, or a press after it. Same limits as FrontWatch.
const BEFORE_MS = 1_000;
const AFTER_MS = 3_000;
x.XSelectInput(display, root, SUBSTRUCTURE | PROPERTY);

let front = property(root, active);
// The extension can ask for the person's Chrome window before the window manager has shown the popup's.
// Keep both requests. Each is good for one arrival in front, and only while still in the same app.
const requests = new Map<bigint, { from: bigint; stamp: bigint; at: number; sent: boolean }>();
let until = 0;

function asked(to: bigint, source: bigint, stamp: bigint): void {
  if (source !== APPLICATION) return requests.clear();
  const at = performance.now();
  for (const [id, request] of requests) if (at - request.at > BEFORE_MS) requests.delete(id);
  const from = requests.get(front)?.from ?? front;
  if (!from || to === front || to === from || property(to, pid) !== chrome || property(from, pid) === chrome) return;
  requests.set(to, { from, stamp, at, sent: false });
}

function look(now: bigint): void {
  if (!now) return; // Between windows none has the keyboard.
  if (front !== now) {
    const back = requests.get(front)?.from;
    requests.delete(front);
    front = now;
    if (front !== back && !requests.has(front)) requests.clear();
  }
  const request = requests.get(front);
  if (!request || request.sent) return;
  const time = performance.now();
  if (time > until || time - request.at > BEFORE_MS) return;
  const back = new BigUint64Array(24);
  back.set([BigInt(CLIENT_MESSAGE), 0n, 0n, display, request.from, active, 32n, APPLICATION, request.stamp, front]);
  x.XSendEvent(display, root, 0, SUBSTRUCTURE | REDIRECT, back);
  x.XFlush(display);
  request.sent = true;
}

// Wait for X11 or for the program to tell us about a popup or a press. Either can come first.
const event = new BigUint64Array(24);
const type = new Int32Array(event.buffer);
// Two pollfd records, each an fd followed by the POLLIN flag and space for the result.
const fds = new Int32Array([0, 1, x.XConnectionNumber(display), 1]);
const input = Buffer.alloc(128);
let changed = false;
writeSync(2, 'ready\n');
for (;;) {
  while (x.XPending(display)) {
    x.XNextEvent(display, event);
    if (event[5] !== active) continue;
    // XClientMessageEvent: window, message type, format, then the source and time.
    if (type[0] === CLIENT_MESSAGE) asked(event[4]!, event[7]!, event[8]!);
    if (type[0] === PROPERTY_NOTIFY) changed = true;
  }
  if (changed) {
    // The property can already name the next window. Read all requests that preceded the answer first.
    const now = property(root, active);
    if (x.XPending(display)) continue;
    changed = false;
    look(now);
    continue;
  }
  if (poll(fds, 2n, -1) < 0) break;
  if (fds[1] !== 1) {
    if (!readSync(0, input)) break;
    until = performance.now() + AFTER_MS;
    changed = true;
  }
}
