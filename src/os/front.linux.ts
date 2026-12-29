// Chrome asks the X11 window manager for the front with a _NET_ACTIVE_WINDOW client message. A click and Alt+Tab
// change the property without that request. A switch from the taskbar has a different source. No keys are observed.
import { dlopen, getRawPointer, getUint32, getUint64, getUint8 } from 'node:ffi';
import { existsSync, readSync, writeSync } from 'node:fs';

const { lib, functions: x } = dlopen('libX11.so.6', {
  XOpenDisplay: { arguments: ['ptr'], return: 'ptr' },
  XConnectionNumber: { arguments: ['ptr'], return: 'i32' },
  XDefaultRootWindow: { arguments: ['ptr'], return: 'u64' },
  XQueryExtension: { arguments: ['ptr', 'str', 'ptr', 'ptr', 'ptr'], return: 'i32' },
  XInternAtom: { arguments: ['ptr', 'str', 'i32'], return: 'u64' },
  XSetErrorHandler: { arguments: ['ptr'], return: 'ptr' },
  XGetWindowProperty: {
    arguments: ['ptr', 'u64', 'u64', 'i64', 'i64', 'i32', 'u64', 'ptr', 'ptr', 'ptr', 'ptr', 'ptr'],
    return: 'i32',
  },
  XChangeProperty: { arguments: ['ptr', 'u64', 'u64', 'u64', 'i32', 'i32', 'ptr', 'i32'], return: 'i32' },
  XLowerWindow: { arguments: ['ptr', 'u64'], return: 'i32' },
  XSync: { arguments: ['ptr', 'i32'], return: 'i32' },
  XFree: { arguments: ['ptr'], return: 'i32' },
  XSelectInput: { arguments: ['ptr', 'u64', 'i64'], return: 'i32' },
  XPending: { arguments: ['ptr'], return: 'i32' },
  XNextEvent: { arguments: ['ptr', 'ptr'], return: 'i32' },
  XGetEventData: { arguments: ['ptr', 'ptr'], return: 'i32' },
  XFreeEventData: { arguments: ['ptr', 'ptr'], return: 'void' },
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
const { functions: xi } = dlopen('libXi.so.6', {
  XIQueryVersion: { arguments: ['ptr', 'ptr', 'ptr'], return: 'i32' },
  XISelectEvents: { arguments: ['ptr', 'u64', 'ptr', 'i32'], return: 'i32' },
});
const opcode = new Int32Array(1);
const canWatch =
  x.XQueryExtension(display, 'XInputExtension', opcode, new Int32Array(1), new Int32Array(1)) &&
  xi.XIQueryVersion(display, Int32Array.of(2), Int32Array.of(0)) === 0;
const GENERIC_EVENT = 35;
const BUTTON_PRESS = 4;
// XIEventMask has two ints (device ID and byte count) followed by a mask pointer. XIAllMasterDevices is 1.
const buttons = new BigUint64Array(3);
buttons[0] = (1n << 32n) | 1n;
buttons[1] = getRawPointer(buttons) + 16n;
const watching = new Set<bigint>();
function watch(win: bigint, on: boolean): void {
  if (watching.has(win) === on) return;
  if (on) watching.add(win);
  else watching.delete(win);
  buttons[2] = on ? 1n << BigInt(BUTTON_PRESS) : 0n;
  xi.XISelectEvents(display, win, buttons, 1);
}
const active = x.XInternAtom(display, '_NET_ACTIVE_WINDOW', 0);
const pid = x.XInternAtom(display, '_NET_WM_PID', 0);
const chrome = BigInt(process.argv[2]!);

const clients = x.XInternAtom(display, '_NET_CLIENT_LIST_STACKING', 0);
const wmState = x.XInternAtom(display, '_NET_WM_STATE', 0);
const above = x.XInternAtom(display, '_NET_WM_STATE_ABOVE', 0);
const hints = x.XInternAtom(display, 'WM_HINTS', 0);
const title = x.XInternAtom(display, '_NET_WM_NAME', 0);
const marker = Buffer.from("Agents' window - ");

// Xlib returns 32-bit properties as an array of longs, 64 bits on both Linux builds.
function property(id: bigint, name: bigint): bigint {
  return read(id, name)[0] ?? 0n;
}
function read(id: bigint, name: bigint, prefix: Buffer = marker): bigint[] {
  const type = new BigUint64Array(1);
  const format = new Int32Array(1);
  const count = new BigUint64Array(1);
  const rest = new BigUint64Array(1);
  const data = new BigUint64Array(1);
  const size = name === clients || name === wmState ? 4096n : 10n;
  if (x.XGetWindowProperty(display, id, name, 0n, size, 0, 0n, type, format, count, rest, data) || !data[0]) return [];
  const ptr = data[0];
  try {
    if (name === title)
      return format[0] === 8 && Number(count[0]) >= prefix.length && prefix.every((c, i) => c === getUint8(ptr, i))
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
const FOCUS_CHANGE = 1n << 21n;
const FOCUS_OUT = 10;
const NOTIFY_GRAB = 1;
const CLIENT_MESSAGE = 33;
const PROPERTY_NOTIFY = 28;
const APPLICATION = 1n;
const PAGER = 2n;
const ACTIVATION_MS = 1_000;
const REPORT_MS = 16;
// Under load the X11 request and the browser report can arrive several frames apart.
const REQUEST_MS = 48;
const REPLY_MS = 50;
// The window manager still has to process Chrome's activation after the input reply.
const SETTLE_MS = 5;
x.XSelectInput(display, root, SUBSTRUCTURE | PROPERTY);

let front = property(root, active);
function watchFocus(win: bigint, on: boolean): void {
  if (win && win !== root)
    x.XSelectInput(display, win, (on ? FOCUS_CHANGE : 0n) | (property(win, pid) === chrome ? PROPERTY : 0n));
}
watchFocus(front, true);
// The extension can ask for the person's Chrome window before the window manager has shown the popup's.
type Request = {
  from: bigint;
  stamp: bigint;
  at: number;
  sentAt: number;
  opening: boolean;
  acting: boolean;
  hinted: boolean;
};
const requests = new Map<bigint, Request>();
let seen = new Set(read(root, clients));
let settlingUntil = 0;

function person(): void {
  for (const win of requests.keys()) seen.add(win);
  requests.clear();
  settlingUntil = 0;
}

function recent(request: Request | undefined, at: number): Request | undefined {
  if (!request) return;
  const limit = request.acting && !request.sentAt ? ACTIVATION_MS : REQUEST_MS;
  return at - (request.sentAt || request.at) <= limit ? request : undefined;
}
function asked(to: bigint, source: bigint, stamp: bigint): void {
  if (source !== APPLICATION) {
    if (source === PAGER && due && watching.has(to)) switchTo(to, stamp);
    else person();
    return;
  }
  if (performance.now() < switchingUntil && (to === chosen || (leaving && seen.has(to) && !requests.size))) return;
  const at = Date.now();
  for (const [id, request] of requests) if (at - request.at > ACTIVATION_MS) requests.delete(id);
  const current = recent(requests.get(front), at);
  const from = current?.from ?? front;
  if (to === front) {
    if (current?.sentAt) activate(current.from, stamp);
    return;
  }
  const interrupted = performance.now() < interruptedUntil;
  const acting = guarded.has(to) || !!current?.acting || at <= settlingUntil || interrupted;
  if (!from || to === from || property(to, pid) !== chrome) return;
  const opening = !seen.has(to);
  if (!interrupted && !guarded.has(to) && !opening && property(from, pid) === chrome) return;
  const pending = requests.get(to);
  if (pending && !pending.sentAt && pending.from === from && (opening || at - pending.at <= REQUEST_MS)) {
    pending.stamp = stamp;
    pending.acting ||= acting;
    return;
  }
  requests.set(to, { from, stamp, at, sentAt: 0, opening, acting, hinted: guarded.get(to) ?? false });
}

function look(now: bigint): void {
  if (!now) return; // Between windows none has the keyboard.
  const at = Date.now();
  const moved = front !== now;
  if (moved) {
    const back = requests.get(front)?.from;
    // Openbox can focus a new popup before Chrome sends its first activation, then activate it again.
    if (!seen.has(now) && !requests.has(now)) asked(now, APPLICATION, 0n);
    if (pressedFront && front === other && !guarded.has(now) && !recent(requests.get(now), at)?.acting) switchTo(now);
    seen = new Set(read(root, clients));
    if (now !== back) requests.delete(front);
    watchFocus(front, false);
    front = now;
    watchFocus(front, true);
    if (front !== back && !requests.has(front) && property(now, pid) !== chrome) requests.clear();
    chosen = 0n;
    leaving = false;
  }
  const request = recent(requests.get(front), at);
  if (!request?.acting || (request.sentAt && !moved)) return;
  if (guarded.has(request.from)) release(request.from);
  activate(request.from, request.stamp);
  request.sentAt ||= Date.now();
}

function activate(win: bigint, stamp: bigint, source = APPLICATION): void {
  const back = new BigUint64Array(24);
  back.set([BigInt(CLIENT_MESSAGE), 0n, 0n, display, win, active, 32n, source, stamp, front]);
  x.XSendEvent(display, root, 0, SUBSTRUCTURE | REDIRECT, back);
  x.XFlush(display);
}

const INPUT_HINT = 1n;
const ICON_POSITION_HINT = 16n;
const OWNER_IN_UNUSED_ICON_X = 5;
const BROWSER_IN_UNUSED_ICON_Y = 6;
const owner = BigInt(process.argv[3] ?? process.pid);
const guarded = new Map<bigint, boolean>();
let prior: bigint[] = [];
let other = 0n;
let pressedFront = false;
let agents = 0n;
let due = 0;
let deadline = 0;
let waitingForRaise = false;
// Menu grabs look like Alt+Tab.
let switchingUntil = 0;
let chosen = 0n;
let leaving = false;
let interruptedUntil = 0;
function guard(target?: Buffer): number {
  const current = property(root, active);
  switchingUntil = 0;
  chosen = 0n;
  leaving = false;
  interruptedUntil = 0;
  waitingForRaise = false;
  deadline = performance.now() + ACTIVATION_MS;
  if (due && current !== other) restore();
  other = current;
  if (!other || other === root) return 0;
  const windows = read(root, clients);
  if (!due) prior = windows;
  due = deadline;
  if (!canWatch) return 0;
  const ours = windows.filter((win) => property(win, pid) === chrome);
  const matches = target ? ours.filter((win) => read(win, title, target)[0]) : [];
  const targets = matches.length ? matches : ours;
  for (const win of targets) if (win !== other) protect(win);
  pressedFront ||= targets.includes(other);
  if (pressedFront) for (const win of ours) if (win !== other) watch(win, true);
  x.XSync(display, 0);
  return Date.now() + Math.ceil(deadline - performance.now());
}

function protect(win: bigint): void {
  if (!win || guarded.has(win) || property(win, pid) !== chrome) return;
  if (prior.indexOf(win) < prior.indexOf(other) && property(win, title)) agents = win;
  x.XSelectInput(display, win, win === front ? PROPERTY | FOCUS_CHANGE : PROPERTY);
  watch(win, true);
  guarded.set(win, setInput(win, false));
}

// KWin and xfwm4 keep input=false after WM_HINTS is deleted. Chrome can change the urgency flag during a press.
function setInput(win: bigint, accept: boolean, recover = false): boolean {
  const current = read(win, hints);
  const flags = current[0] ?? 0n;
  if (flags & ICON_POSITION_HINT) return false;
  const tag = current[OWNER_IN_UNUSED_ICON_X];
  const browser = current[BROWSER_IN_UNUSED_ICON_Y];
  if (accept) {
    if (!tag || browser !== chrome) return false;
    if (tag !== owner && (!recover || existsSync(`/proc/${tag}`))) return false;
  } else if (tag || browser || (flags & INPUT_HINT && !current[1])) return false;
  const next = new BigUint64Array(9);
  next.set(current);
  next[0] = flags | INPUT_HINT;
  next[1] = accept ? 1n : 0n;
  next[OWNER_IN_UNUSED_ICON_X] = accept ? 0n : owner;
  next[BROWSER_IN_UNUSED_ICON_Y] = accept ? 0n : chrome;
  x.XChangeProperty(display, win, hints, hints, 32, 0, next, next.length);
  return true;
}

function restore(reason?: 'settled' | 'raised'): void {
  if (!due) return;
  if (property(root, active) === other) {
    const now = read(root, clients);
    const before = prior.indexOf(other);
    const after = now.indexOf(other);
    // Chrome can reply before the window manager raises it. Wait for the stacking change or the original deadline.
    if (
      reason === 'settled' &&
      performance.now() < deadline &&
      after > 0 &&
      now.slice(0, after).some((id) => requests.get(id)?.hinted)
    ) {
      waitingForRaise = true;
      due = deadline;
      return;
    }
    const added = now.filter((win) => !prior.includes(win) && property(win, pid) === chrome);
    const [win] = added;
    if (added.length === 1 && win && property(win, title)) agents = win;
    if (reason !== 'raised') seen = new Set(now);
    if (agents && now.indexOf(agents) > prior.indexOf(agents) && property(agents, pid) === chrome)
      x.XLowerWindow(display, agents);
    const below = before < 0 || after < 0 ? [] : prior.slice(0, before);
    const raised = below.filter((id, i) => {
      const position = now.indexOf(id);
      return (
        position > after ||
        (requests.get(id)?.hinted && below.slice(i + 1).some((w) => now.includes(w) && now.indexOf(w) < position))
      );
    });
    // A regular window can reach the top of its layer without passing an always-on-top app.
    const pinned = reason === 'settled' && requests.size > 0 && read(other, wmState).includes(above);
    for (const win of pinned ? below : raised) if (requests.get(win)?.hinted) requests.delete(win);
    const last = raised.findLast((id) => id !== agents && guarded.has(id));
    if (last)
      for (const win of prior.slice(0, prior.indexOf(last) + 1).reverse())
        if (now.includes(win)) x.XLowerWindow(display, win);
  }
  if (reason !== 'raised') releaseAll();
}

function release(win: bigint): void {
  if (guarded.get(win)) setInput(win, true);
  guarded.delete(win);
  if (!requests.has(win)) watch(win, false);
}

function releaseAll(): void {
  if (!due) return;
  for (const win of guarded.keys()) release(win);
  x.XSync(display, 0);
  agents = 0n;
  pressedFront = false;
  waitingForRaise = false;
  due = 0;
}

function clicked(event: BigUint64Array): void {
  if (!x.XGetEventData(display, event)) return;
  const data = event[6]!;
  // X11 usually reports vertical wheel steps as buttons 4 and 5 in XIDeviceEvent.detail.
  const stamp = getUint64(data, 40);
  const button = getUint32(data, 56);
  const win = getUint64(data, 72);
  x.XFreeEventData(display, event);
  if (button > 3 || !watching.has(win)) return;
  if (due) switchTo(win, stamp);
  else person();
}

function switchTo(win: bigint, stamp?: bigint): void {
  if (stamp !== undefined || !requests.has(win)) person();
  switchingUntil = performance.now() + REQUEST_MS;
  chosen = win;
  const chromeMayRedirect = win === agents;
  if (chromeMayRedirect) {
    releaseAll();
    if (stamp !== undefined && property(root, active) === other) activate(win, stamp, PAGER);
    return;
  }
  release(win);
  const previous = other;
  other = win;
  prior = [...prior.filter((id) => id !== win), win];
  if (stamp !== undefined) activate(win, stamp, PAGER);
  if (pressedFront) protect(previous);
  pressedFront = false;
  x.XFlush(display);
}

for (const win of read(root, clients)) if (property(win, pid) === chrome) setInput(win, true, true);
if (process.argv[3]) {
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
let guardBy = 0;
let target: Buffer | undefined;
let pending = '';
writeSync(2, 'ready\n');
for (;;) {
  if (due && performance.now() >= due) restore('settled');
  while (x.XPending(display)) {
    x.XNextEvent(display, event);
    if (type[0] === GENERIC_EVENT && type[8] === opcode[0] && type[9] === BUTTON_PRESS) clicked(event);
    // Openbox can skip windows with the no-input hint on Alt+Tab.
    if (type[0] === FOCUS_OUT && event[4] === front) {
      if (type[10] === NOTIFY_GRAB) {
        person();
        if (due) interruptedUntil = deadline;
        switchingUntil = Math.max(switchingUntil, performance.now() + (due ? 1_000 : 500));
        releaseAll();
      } else leaving = performance.now() < switchingUntil && !requests.size;
    }
    if (due && type[0] === PROPERTY_NOTIFY && event[5] === clients) {
      if (waitingForRaise) due = performance.now();
      else restore('raised');
    }
    if (type[0] === PROPERTY_NOTIFY && event[5] === hints && !guarded.has(event[4]!)) {
      if (setInput(event[4]!, true) && event[4] === chosen) activate(chosen, 0n, PAGER);
    }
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
  const start = Math.min(guardBy, switchingUntil);
  if (guardBy && performance.now() >= start) {
    const until = guard(target);
    target = undefined;
    writeSync(2, until ? `guarded ${until}\n` : 'before\n');
    guardBy = 0;
    continue;
  }
  let wake = start && due ? Math.min(start, due) : start || due;
  if (!due && watching.size) {
    const at = Date.now();
    for (const win of watching) {
      const request = recent(requests.get(win), at);
      if (!request) watch(win, false);
      else {
        const until = performance.now() + (request.at + ACTIVATION_MS - at);
        wake = wake ? Math.min(wake, until) : until;
      }
    }
    x.XFlush(display);
  }
  if (poll(fds, 2n, wake ? Math.max(1, Math.ceil(wake - performance.now())) : -1) < 0) break;
  if (fds[1] !== 1) {
    const bytes = readSync(0, input);
    if (!bytes) break;
    const commands = (pending + input.toString('ascii', 0, bytes)).split('\n');
    pending = commands.pop()!;
    for (const command of commands) {
      if (command.startsWith('before ')) {
        const [, by, name] = command.split(' ');
        const left = Number(by) - Date.now();
        target = name ? Buffer.from(name, 'base64') : undefined;
        if (left <= 0) writeSync(2, 'before\n');
        else guardBy = performance.now() + Math.max(0, left - REPLY_MS);
      }
      if (command.startsWith('back ')) {
        const [at = 0, started = at] = command.slice(5).split(' ').map(Number);
        const until = at + REQUEST_MS;
        settlingUntil = Math.max(settlingUntil, until);
        if (due) due = Math.max(due, performance.now() + SETTLE_MS);
        for (const request of requests.values())
          if (request.at >= started - REPORT_MS && request.at <= (request.opening ? at + ACTIVATION_MS : until))
            request.acting = true;
        changed = true;
      }
      if (command === 'person') person();
      if (command === 'after') {
        if (guardBy) {
          guardBy = 0;
          writeSync(2, 'before\n');
        }
        const replied = performance.now();
        deadline = Math.min(deadline, replied + REQUEST_MS);
        due = Math.min(due, replied + SETTLE_MS);
        interruptedUntil = Math.min(interruptedUntil, replied + REQUEST_MS);
      }
    }
  }
}
restore();
