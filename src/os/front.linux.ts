// Chrome asks the X11 window manager for the front with a _NET_ACTIVE_WINDOW client message. A click and Alt+Tab
// change the property without that request. A switch from the taskbar has a different source. No keys are observed.
import { dlopen, getUint64, getUint8 } from 'node:ffi';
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
  XChangeProperty: { arguments: ['ptr', 'u64', 'u64', 'u64', 'i32', 'i32', 'ptr', 'i32'], return: 'i32' },
  XDeleteProperty: { arguments: ['ptr', 'u64', 'u64'], return: 'i32' },
  XRaiseWindow: { arguments: ['ptr', 'u64'], return: 'i32' },
  XLowerWindow: { arguments: ['ptr', 'u64'], return: 'i32' },
  XSync: { arguments: ['ptr', 'i32'], return: 'i32' },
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

const clients = x.XInternAtom(display, '_NET_CLIENT_LIST_STACKING', 0);
const hints = x.XInternAtom(display, 'WM_HINTS', 0);
const title = x.XInternAtom(display, '_NET_WM_NAME', 0);
const marker = Buffer.from("Agents' window - ");

// Xlib returns 32-bit properties as an array of longs, 64 bits on both Linux builds.
function property(id: bigint, name: bigint): bigint {
  return read(id, name)[0] ?? 0n;
}
function read(id: bigint, name: bigint): bigint[] {
  const type = new BigUint64Array(1);
  const format = new Int32Array(1);
  const count = new BigUint64Array(1);
  const rest = new BigUint64Array(1);
  const data = new BigUint64Array(1);
  const size = name === clients ? 4096n : 10n;
  if (x.XGetWindowProperty(display, id, name, 0n, size, 0, 0n, type, format, count, rest, data) || !data[0]) return [];
  const ptr = data[0];
  try {
    if (name === title)
      return format[0] === 8 && Number(count[0]) >= marker.length && marker.every((c, i) => c === getUint8(ptr, i))
        ? [1n]
        : [];
    if (format[0] !== 32 || (name === hints && (type[0] !== hints || count[0] !== 9n))) return [-1n];
    return Array.from({ length: Number(count[0]) }, (_, i) => getUint64(ptr, 8 * i));
  } finally {
    x.XFree(ptr);
  }
}

const SUBSTRUCTURE = 1n << 19n;
const REDIRECT = 1n << 20n;
const PROPERTY = 1n << 22n;
const CLIENT_MESSAGE = 33;
const PROPERTY_NOTIFY = 28;
const APPLICATION = 1n;
const ACTIVATION_MS = 1_000;
const MAX_GUARD_MS = 250;
// The window manager still has to process Chrome's activation after the input reply.
const SETTLE_MS = 5;
x.XSelectInput(display, root, SUBSTRUCTURE | PROPERTY);

let front = property(root, active);
// The extension can ask for the person's Chrome window before the window manager has shown the popup's.
const requests = new Map<bigint, { from: bigint; stamp: bigint; expires: number; sent: boolean; acting: boolean }>();
let seen = read(root, clients);
let mapped: { id: bigint; from: bigint; expires: number } | undefined;
let settlingUntil = 0;

function person(): void {
  requests.clear();
  mapped = undefined;
  settlingUntil = 0;
}

function asked(to: bigint, source: bigint, stamp: bigint): void {
  if (source !== APPLICATION) return person();
  const at = performance.now();
  for (const [id, request] of requests) if (at > request.expires) requests.delete(id);
  const current = requests.get(front);
  if (mapped && at > mapped.expires) mapped = undefined;
  const from = mapped?.id === front ? mapped.from : (current?.from ?? front);
  if (!from || to === front || to === from || property(to, pid) !== chrome) return;
  const acting = !!due || !!current?.acting || at <= settlingUntil || mapped?.id === front;
  requests.set(to, { from, stamp, expires: at + ACTIVATION_MS, sent: false, acting });
}

function look(now: bigint): void {
  if (!now) return; // Between windows none has the keyboard.
  if (front !== now) {
    const back = requests.get(front)?.from;
    // Openbox can focus a new popup before Chrome sends its first activation, then activate it again.
    if (!seen.includes(now) && property(now, pid) === chrome) {
      if (!requests.has(now)) asked(now, APPLICATION, 0n);
      mapped = { id: now, from: back ?? front, expires: performance.now() + ACTIVATION_MS };
    } else if (mapped?.id === now && !requests.has(now)) asked(now, APPLICATION, 0n);
    seen = read(root, clients);
    requests.delete(front);
    front = now;
    if (front !== back && !requests.has(front)) requests.clear();
  }
  const request = requests.get(front);
  if (!request?.acting || request.sent || performance.now() > request.expires) return;
  const back = new BigUint64Array(24);
  back.set([BigInt(CLIENT_MESSAGE), 0n, 0n, display, request.from, active, 32n, APPLICATION, request.stamp, front]);
  x.XSendEvent(display, root, 0, SUBSTRUCTURE | REDIRECT, back);
  x.XFlush(display);
  request.sent = true;
}

// Openbox accepts the no-input hint for focus, but can still raise the window.
const noInput = new BigUint64Array(9);
const INPUT_HINT = 1n;
const OWNER_IN_UNUSED_ICON_X = 5;
noInput[0] = INPUT_HINT;
noInput[OWNER_IN_UNUSED_ICON_X] = BigInt(process.argv[3] ?? process.pid);
const guarded = new Set<bigint>();
let prior: bigint[] = [];
let other = 0n;
let agents = 0n;
let due = 0;
let deadline = 0;
let waitingForRaise = false;
function guard(): void {
  waitingForRaise = false;
  deadline = performance.now() + MAX_GUARD_MS;
  const current = property(root, active);
  if (due && current !== other) restore();
  other = current;
  if (!other || property(other, pid) === chrome) return;
  const windows = read(root, clients);
  if (!due) prior = windows;
  due = deadline;
  for (const win of windows) {
    if (guarded.has(win) || property(win, pid) !== chrome || read(win, hints).length) continue;
    if (prior.indexOf(win) < prior.indexOf(other) && property(win, title)) agents = win;
    guarded.add(win);
    x.XChangeProperty(display, win, hints, hints, 32, 0, noInput, noInput.length);
  }
  x.XSync(display, 0);
}

function removeHint(win: bigint): void {
  const current = read(win, hints);
  if (current.length === noInput.length && current.every((v, i) => v === noInput[i]))
    x.XDeleteProperty(display, win, hints);
}

function restore(settling = false): void {
  if (!due) return;
  if (property(root, active) === other) {
    const now = read(root, clients);
    const before = prior.indexOf(other);
    const after = now.indexOf(other);
    // Chrome can reply before the window manager raises it. Wait for the stacking change or the original deadline.
    if (
      settling &&
      performance.now() < deadline &&
      after > 0 &&
      now.slice(0, after).some((id) => requests.get(id)?.acting)
    ) {
      waitingForRaise = true;
      due = deadline;
      return;
    }
    const added = now.filter((win) => !prior.includes(win) && property(win, pid) === chrome);
    const [win] = added;
    if (added.length === 1 && win && property(win, title)) agents = win;
    if (agents && now.indexOf(agents) > prior.indexOf(agents) && property(agents, pid) === chrome)
      x.XLowerWindow(display, agents);
    const raised = before < 0 || after < 0 ? [] : prior.slice(0, before).filter((id) => now.indexOf(id) > after);
    for (const win of guarded) requests.delete(win);
    const first = raised.find((id) => id !== agents && guarded.has(id));
    if (first) {
      for (const win of prior.slice(prior.indexOf(first) + 1, before + 1))
        if (win !== agents && now.includes(win)) x.XRaiseWindow(display, win);
    }
  }
  for (const win of guarded) removeHint(win);
  x.XSync(display, 0);
  agents = 0n;
  guarded.clear();
  waitingForRaise = false;
  due = 0;
}

if (process.argv[3]) {
  for (const win of read(root, clients)) if (property(win, pid) === chrome) removeHint(win);
  x.XSync(display, 0);
  process.exit(0);
}
process.once('exit', () => restore());
const event = new BigUint64Array(24);
const type = new Int32Array(event.buffer);
// Two pollfd records, each an fd followed by the POLLIN flag and space for the result.
const fds = new Int32Array([0, 1, x.XConnectionNumber(display), 1]);
const input = Buffer.alloc(128);
let changed = false;
let pending = '';
writeSync(2, 'ready\n');
for (;;) {
  if (due && performance.now() >= due) restore(true);
  while (x.XPending(display)) {
    x.XNextEvent(display, event);
    if (waitingForRaise && type[0] === PROPERTY_NOTIFY && event[5] === clients) due = performance.now();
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
  if (poll(fds, 2n, due ? Math.max(1, Math.ceil(due - performance.now())) : -1) < 0) break;
  if (fds[1] !== 1) {
    const bytes = readSync(0, input);
    if (!bytes) break;
    const commands = (pending + input.toString('ascii', 0, bytes)).split('\n');
    pending = commands.pop()!;
    for (const command of commands) {
      if (command === 'before') {
        guard();
        writeSync(2, 'before\n');
      }
      if (command === 'back') {
        settlingUntil = performance.now() + SETTLE_MS;
        if (due) due = Math.max(due, settlingUntil);
        for (const request of requests.values()) request.acting = true;
        changed = true;
      }
      if (command === 'person') person();
      if (command === 'after' && due) due = Math.min(due, performance.now() + SETTLE_MS);
    }
  }
}
restore();
