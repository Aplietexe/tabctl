// The part of X11 that the helper needs (front-helper.ts), through libX11 and libXi. Properties and what is in them go by
// their names. A test has a small imitation of all this (test/harness/x11-imitation.ts).
import { dlopen, getRawPointer, getUint32, toBuffer, toString } from 'node:ffi';
import { NONE, type Win } from '../core/names.ts';

const { lib, functions: x } = dlopen('libX11.so.6', {
  XOpenDisplay: { arguments: ['ptr'], return: 'ptr' },
  XConnectionNumber: { arguments: ['ptr'], return: 'i32' },
  XDefaultRootWindow: { arguments: ['ptr'], return: 'u64' },
  XQueryExtension: { arguments: ['ptr', 'str', 'ptr', 'ptr', 'ptr'], return: 'i32' },
  XInternAtom: { arguments: ['ptr', 'str', 'i32'], return: 'u64' },
  XGetAtomName: { arguments: ['ptr', 'u64'], return: 'ptr' },
  XSetErrorHandler: { arguments: ['ptr'], return: 'ptr' },
  XGetWindowProperty: {
    arguments: ['ptr', 'u64', 'u64', 'i64', 'i64', 'i32', 'u64', 'ptr', 'ptr', 'ptr', 'ptr', 'ptr'],
    return: 'i32',
  },
  XChangeProperty: { arguments: ['ptr', 'u64', 'u64', 'u64', 'i32', 'i32', 'ptr', 'i32'], return: 'i32' },
  XDeleteProperty: { arguments: ['ptr', 'u64', 'u64'], return: 'i32' },
  XCreateSimpleWindow: {
    arguments: ['ptr', 'u64', 'i32', 'i32', 'u32', 'u32', 'u32', 'u64', 'u64'],
    return: 'u64',
  },
  XMoveWindow: { arguments: ['ptr', 'u64', 'i32', 'i32'], return: 'i32' },
  XDefaultScreen: { arguments: ['ptr'], return: 'i32' },
  XReconfigureWMWindow: { arguments: ['ptr', 'u64', 'i32', 'u32', 'ptr'], return: 'i32' },
  XLowerWindow: { arguments: ['ptr', 'u64'], return: 'i32' },
  XGetInputFocus: { arguments: ['ptr', 'ptr', 'ptr'], return: 'i32' },
  XSetInputFocus: { arguments: ['ptr', 'u64', 'i32', 'u64'], return: 'i32' },
  XGrabServer: { arguments: ['ptr'], return: 'i32' },
  XUngrabServer: { arguments: ['ptr'], return: 'i32' },
  XQueryTree: { arguments: ['ptr', 'u64', 'ptr', 'ptr', 'ptr', 'ptr'], return: 'i32' },
  XGetWindowAttributes: { arguments: ['ptr', 'u64', 'ptr'], return: 'i32' },
  XQueryPointer: { arguments: ['ptr', 'u64', 'ptr', 'ptr', 'ptr', 'ptr', 'ptr', 'ptr', 'ptr'], return: 'i32' },
  XSelectInput: { arguments: ['ptr', 'u64', 'i64'], return: 'i32' },
  XSendEvent: { arguments: ['ptr', 'u64', 'i32', 'i64', 'ptr'], return: 'i32' },
  XPending: { arguments: ['ptr'], return: 'i32' },
  XNextEvent: { arguments: ['ptr', 'ptr'], return: 'i32' },
  XWindowEvent: { arguments: ['ptr', 'u64', 'i64', 'ptr'], return: 'i32' },
  XGetEventData: { arguments: ['ptr', 'ptr'], return: 'i32' },
  XFreeEventData: { arguments: ['ptr', 'ptr'], return: 'void' },
  XSync: { arguments: ['ptr', 'i32'], return: 'i32' },
  XFree: { arguments: ['ptr'], return: 'i32' },
});
const xi = dlopen('libXi.so.6', {
  XIQueryVersion: { arguments: ['ptr', 'ptr', 'ptr'], return: 'i32' },
  XISelectEvents: { arguments: ['ptr', 'u64', 'ptr', 'i32'], return: 'i32' },
});
const c = dlopen(null, { poll: { arguments: ['ptr', 'u64', 'i32'], return: 'i32' } });
/** One that nothing refers to any more is unloaded. The next press of the mouse would then end in a part of libXi that is gone. */
export const libraries = [lib, xi, c];

const display = x.XOpenDisplay(null);
if (!display) process.exit(0);
// A window can be gone by the time somebody asks about it.
x.XSetErrorHandler(lib.registerCallback({ arguments: ['ptr', 'ptr'], return: 'i32' }, () => 0));

const atoms = new Map<string, number>();
const titles = new Map<number, string>();
function atom(name: string): number {
  const found = atoms.get(name) ?? Number(x.XInternAtom(display, name, 0));
  atoms.set(name, found);
  titles.set(found, name);
  return found;
}
function nameOf(one: number): string {
  const found = titles.get(one);
  if (found !== undefined) return found;
  const at = x.XGetAtomName(display, BigInt(one));
  const name = (at && toString(at)) || '';
  if (at) x.XFree(at);
  titles.set(one, name);
  return name;
}
export const root = Number(x.XDefaultRootWindow(display)) as Win;
/** What a property holds, if not numbers. */
const TYPES: Readonly<Record<string, string>> = { _NET_WM_STATE: 'ATOM', WM_HINTS: 'WM_HINTS' };
export const EVERY_DESK = 0xffff_ffff;
const ACTIVE = '_NET_ACTIVE_WINDOW';
const PING = '_NET_WM_PING';
const STATE = '_NET_WM_STATE';
const ABOVE = '_NET_WM_STATE_ABOVE';

const STRUCTURE = 1n << 17n;
const SUBSTRUCTURE = 1n << 19n;
const REDIRECT = 1n << 20n;
const FOCUS = 1n << 21n;
const PROPERTY = 1n << 22n;
const FOCUS_IN = 9;
const FOCUS_OUT = 10;
const CREATED = 16;
const UNMAPPED = 18;
const MAPPED = 19;
const MOVED = 22;
const CHANGED = 28;
const MESSAGE = 33;
const GENERIC = 35;
const RAW_PRESS = 15;
const VIEWABLE = 2;
const SIBLING = 32;
const STACK_MODE = 64;

/** Where a function puts something. */
const int = (): Int32Array => new Int32Array(1);
const ulong = (): BigUint64Array => new BigUint64Array(1);

function read<T>(win: Win, name: string, format: number, take: (at: bigint, count: number) => T, none: T): T {
  const [is, size, count, left, at] = [ulong(), int(), ulong(), ulong(), ulong()];
  const [its, property] = [BigInt(win), BigInt(atom(name))];
  const failed = x.XGetWindowProperty(display, its, property, 0n, 4096n, 0, 0n, is, size, count, left, at);
  const [data] = at;
  if (failed || !data) return none;
  try {
    return size[0] === format ? take(data, Number(count[0])) : none;
  } finally {
    x.XFree(data);
  }
}
// Xlib gives each number of 32 bits as a long.
export const numbers = (win: Win, name: string): readonly number[] =>
  read(win, name, 32, (at, n) => Array.from({ length: n }, (_, i) => getUint32(at, 8 * i)), []);
export const names = (win: Win, name: string): readonly string[] => numbers(win, name).map(nameOf);
export const text = (win: Win, name: string): string => read(win, name, 8, (at, n) => toBuffer(at, n).toString(), '');
export function write(win: Win, name: string, values: readonly (number | string)[]): void {
  const data = new BigUint64Array(values.map((one) => BigInt(typeof one === 'string' ? atom(one) : one)));
  const type = atom(TYPES[name] ?? 'CARDINAL');
  x.XChangeProperty(display, BigInt(win), BigInt(atom(name)), BigInt(type), 32, 0, data, data.length);
}
export const remove = (win: Win, name: string): void =>
  void x.XDeleteProperty(display, BigInt(win), BigInt(atom(name)));
const SUPPORTS = '_NET_SUPPORTING_WM_CHECK';
export function managerName(): string {
  const [its = 0] = numbers(root, SUPPORTS);
  return text(its as Win, '_NET_WM_NAME');
}

// ---- the clock of the server, in ms. It starts again after 49 days.

let time = 0;
const CLOCK = '_TABCTL_CLOCK';
const since = (stamp: number): number => (time && stamp ? time + ((stamp - time) | 0) : stamp || time);
const own = x.XCreateSimpleWindow(display, BigInt(root), 0, 0, 1, 1, 0, 0n, 0n);
export function clock(): number {
  write(Number(own) as Win, CLOCK, [0]);
  const event = new BigUint64Array(24);
  x.XWindowEvent(display, own, PROPERTY, event);
  return (time = since(Number(event[6])));
}
/** This moment by the clock of the server. */
export const stampOf = (moment: number): number => clock() - (Date.now() - moment);
/** Another clock, which nobody can change. */
export const now = (): number => performance.now();

function around(win: bigint): { readonly above: bigint; readonly within: readonly bigint[] } {
  const [above, children, count] = [ulong(), ulong(), int()];
  if (!x.XQueryTree(display, win, ulong(), above, children, count)) return { above: 0n, within: [] };
  const [at] = children;
  const within = Array.from({ length: at ? count[0]! : 0 }, (_, i) => BigInt(getUint32(at!, 8 * i)));
  if (at) x.XFree(at);
  return { above: above[0]!, within };
}
/** Those that no window manager gets, such as menus, and that can be seen now. */
export const shown = (): readonly Win[] =>
  around(BigInt(root)).within.flatMap((win) => {
    const about = new Int32Array(34);
    const isThere = x.XGetWindowAttributes(display, win, about) && about[23] === VIEWABLE;
    return isThere && about[30] ? [Number(win) as Win] : [];
  });
/** Window managers write this on each window of an app, also before it is in their list. */
export const isManaged = (win: Win): boolean => win > 0 && numbers(win, 'WM_STATE').length > 0;
/** What had the keyboard when no window of an app did, such as a launcher. */
let other = 0n;
/** The window that has the keyboard, also if a part of it has. */
export function focused(): Win | undefined {
  const found = ulong();
  x.XGetInputFocus(display, found, int());
  for (let win = found[0]!; win > 1n && Number(win) !== root; win = around(win).above)
    if (isManaged(Number(win) as Win)) return Number(win) as Win;
  // 1 is wherever the mouse is. Window managers do not leave it at that.
  if (found[0]! > 1n) other = found[0]!;
  return undefined;
}
/** Nobody sees this window. Most window managers have the keyboard there when nobody else has it. */
const managers = (): bigint => BigInt(numbers(root, SUPPORTS)[0] ?? 1);
/** The one of these that the mouse is over. NONE: over no window at all. Window managers put each into a frame of theirs. */
export function under(all: readonly Win[]): Win | undefined {
  const child = ulong();
  for (let win = BigInt(root); win; win = child[0]!) {
    if (all.includes(Number(win) as Win)) return Number(win) as Win;
    child[0] = 0n;
    x.XQueryPointer(display, win, ulong(), child, int(), int(), int(), int(), int());
    if (!child[0] && Number(win) === root) return NONE;
  }
  return undefined;
}
export const listen = (win: Win): void => void x.XSelectInput(display, BigInt(win), FOCUS | PROPERTY | STRUCTURE);

function send(to: Win, about: Win, type: string, data: readonly number[], mask: bigint): void {
  const event = new BigUint64Array(24);
  event.set([BigInt(MESSAGE), 0n, 0n, display!, BigInt(about), BigInt(atom(type)), 32n, ...data.map(BigInt)]);
  x.XSendEvent(display, BigInt(to), 0, mask, event);
}
/** As a taskbar does. `win` can be the screen itself. */
const ask = (win: Win, type: string, data: readonly number[]): void =>
  send(root, win, type, data, SUBSTRUCTURE | REDIRECT);
/**
 * The last number is ours: it tells which of these came from here. Without the time Xfwm4 takes one from before, and nothing
 * comes of it if the keyboard went somewhere since.
 */
export const activate = (win: Win): void => ask(win, ACTIVE, [2, clock(), 0, 0, process.pid]);
export const minimise = (win: Win): void => ask(win, 'WM_CHANGE_STATE', [3]);
export const moveTo = (win: Win, desk = EVERY_DESK): void => ask(win, '_NET_WM_DESKTOP', [desk, 2]);
export const showDesk = (desk: number): void => ask(root, '_NET_CURRENT_DESKTOP', [desk, clock()]);
export const setState = (win: Win, state: string, isOn: boolean): void =>
  ask(win, STATE, [isOn ? 1 : 0, atom(state), 0, 2]);
/**
 * Without the window manager. NONE: as it was when no window had the keyboard. If the window goes, the keys go to where the
 * mouse is, as window managers have it.
 */
export function focus(win: Win): void {
  const had = focused() === win;
  const nobody = around(other).above ? other : managers();
  x.XSetInputFocus(display, win === NONE ? nobody : BigInt(win), 1, 0n);
  // Then the server says nothing. But Xfwm4 does not know of it if the window took no keys when it got them.
  if (had) x.XSendEvent(display, BigInt(win), 0, FOCUS, focusEvent(win, true));
  // Xfwm4 asks for the keyboard as of the last time that it heard of. Nothing comes of that if it is from before this.
  write(root, CLOCK, [0]);
}
const RESTACK = '_NET_RESTACK_WINDOW';
/** Under all others. KWin lets an app do that only among its own windows, and a taskbar as it likes. */
export function lower(win: Win): void {
  if (names(root, '_NET_SUPPORTED').includes(RESTACK)) ask(win, RESTACK, [2, 0, 1]);
  else x.XLowerWindow(display, BigInt(win));
}
/** `mode`: 0 is right over the other one, and 1 right under it. */
function put(win: Win, other: Win, mode: bigint): void {
  // First five numbers that stay as they are.
  const changes = new BigUint64Array([0n, 0n, 0n, BigInt(other), mode]);
  x.XReconfigureWMWindow(display, BigInt(win), x.XDefaultScreen(display), SIBLING | STACK_MODE, changes);
}
export const putOver = (win: Win, other: Win): void => put(win, other, 0n);
/** For KWin a window that was put under another was also used before that one. */
export const putUnder = (win: Win, other: Win): void => put(win, other, 1n);
/** The window manager gets this in its turn, and lets it happen. */
export const askManager = (round: number): void =>
  void x.XMoveWindow(display, own, round % 0x4000, Math.floor(round / 0x4000));
/** The app answers from where it also handles its input. */
export const askWindow = (win: Win, round: number): void =>
  send(win, win, 'WM_PROTOCOLS', [atom(PING), round, win, process.pid], 0n);

/** `look`: whether it has the keyboard then. Nobody can change that while the server listens to us alone. */
function tells(win: Win, look: (hasKeys: boolean) => boolean | undefined): void {
  x.XGrabServer(display);
  const has = look(focused() === win);
  // An app takes note only of what is new, so it hears of the contrary first.
  if (has !== undefined) for (const one of [!has, has]) x.XSendEvent(display, BigInt(win), 0, 0n, focusEvent(win, one));
  x.XUngrabServer(display);
}
/**
 * Only the app of this window hears that it has the keyboard, or that it has not. Nothing changes about where the keys go.
 * Where they are nothing is said: the pages there would hear of it.
 */
export const pretend = (win: Win, has: boolean): void => tells(win, (hasKeys) => (hasKeys ? undefined : has));
/** What is true, for an app that took in only a part of it. */
export const repeat = (win: Win): void => tells(win, (hasKeys) => hasKeys);
function focusEvent(win: Win, has: boolean): BigUint64Array {
  const event = new BigUint64Array(24);
  // The last number is two of 32 bits: no grab, and that it came from another app.
  event.set([BigInt(has ? FOCUS_IN : FOCUS_OUT), 0n, 0n, display!, BigInt(win), 3n << 32n]);
  return event;
}

export type ScreenEvent =
  /** Without those that no window manager gets, such as menus. */
  | { readonly is: 'made'; readonly win: Win }
  /** One of those can be seen now, or not any more. */
  | { readonly is: 'shown' | 'hidden'; readonly win: Win }
  | { readonly is: 'focus'; readonly win: Win }
  /** Its app knows now that it does not have the keyboard. */
  | { readonly is: 'left'; readonly win: Win }
  /** That one cannot be seen any more, and so it has no keyboard either. Not every app takes that in. */
  | { readonly is: 'unmapped'; readonly win: Win }
  /** Its app wants it over all others. */
  | { readonly is: 'lifted'; readonly win: Win }
  | {
      readonly is: 'wants';
      readonly win: Win;
      readonly isByPerson: boolean;
      readonly isOwn: boolean;
      readonly stamp: number;
    }
  | { readonly is: 'press'; readonly stamp: number }
  /** For a while no app gets the keys, such as for Alt+Tab, a launcher or another shortcut that works everywhere. */
  | { readonly is: 'grab'; readonly isOver: boolean }
  | { readonly is: 'passed'; readonly round: number }
  | { readonly is: 'changed'; readonly win: Win; readonly name: string };

x.XSelectInput(display, BigInt(root), SUBSTRUCTURE | PROPERTY);
x.XSelectInput(display, own, PROPERTY);
const opcode = int();
export const hearsPresses =
  x.XQueryExtension(display, 'XInputExtension', opcode, int(), int()) &&
  xi.functions.XIQueryVersion(display, Int32Array.of(2), Int32Array.of(2)) === 0;
if (hearsPresses) {
  // All mice, 4 bytes of a mask, and where that is.
  const mask = new BigUint64Array([(4n << 32n) | 1n, 0n, 1n << BigInt(RAW_PRESS)]);
  mask[1] = getRawPointer(mask) + 16n;
  xi.functions.XISelectEvents(display, BigInt(root), mask, 1);
}
clock();

const event = new BigUint64Array(24);
const small = new Int32Array(event.buffer);
/** They came with the answers of the server, and nobody has taken them yet. */
const queue: ScreenEvent[] = [];
/** Sends what is not sent yet, too. */
export function hasMore(): boolean {
  while (x.XPending(display) > 0) {
    x.XNextEvent(display, event);
    const one = translate();
    if (one) queue.push(one);
  }
  return queue.length > 0;
}
export function* events(): Generator<ScreenEvent> {
  while (hasMore()) yield queue.shift()!;
}
/** `events` has yet to tell that this property changed. So what it holds is from later. */
export const willChange = (win: Win, name: string): boolean =>
  hasMore() && queue.some((one) => one.is === 'changed' && one.win === win && one.name === name);
function translate(): ScreenEvent | undefined {
  const [win, name] = [Number(event[4]) as Win, Number(event[5])];
  switch (small[0]!) {
    case CREATED:
      return small[17] ? undefined : { is: 'made', win: name as Win };
    case FOCUS_IN:
    case FOCUS_OUT: {
      const [mode, detail] = [small[10], small[11]!];
      if (mode === 1 && small[0] === FOCUS_OUT) return { is: 'grab', isOver: false };
      if (mode === 2 && small[0] === FOCUS_IN) return { is: 'grab', isOver: true };
      // The window that the mouse is over hears of that too, or they went to a part of the window. From 5 on they go to where
      // the mouse is, or nowhere.
      if (mode === 1 || mode === 2 || detail === 2 || detail >= 5) return undefined;
      return { is: small[0] === FOCUS_IN ? 'focus' : 'left', win };
    }
    case UNMAPPED:
      return win === root ? { is: 'hidden', win: name as Win } : { is: 'unmapped', win };
    case MAPPED:
      return small[12] ? { is: 'shown', win: name as Win } : undefined;
    case MESSAGE: {
      const [first, second, , fourth, last] = Array.from(event.subarray(7, 12), Number);
      if (name === atom(ACTIVE))
        return { is: 'wants', win, isByPerson: first !== 1, isOwn: last === process.pid, stamp: since(second!) };
      if (name === atom(STATE))
        return first === 1 && second === atom(ABOVE) && fourth === 1 ? { is: 'lifted', win } : undefined;
      const isAnswer = first === atom(PING) && Number(event[10]) === process.pid;
      return isAnswer ? { is: 'passed', round: second! } : undefined;
    }
    case MOVED:
      return Number(event[5]) === Number(own) ? { is: 'passed', round: small[12]! + small[13]! * 0x4000 } : undefined;
    case CHANGED:
      time = since(Number(event[6]));
      return name === atom(CLOCK) ? undefined : { is: 'changed', win, name: nameOf(name) };
    case GENERIC: {
      if (small[8] !== opcode[0] || small[9] !== RAW_PRESS || !x.XGetEventData(display, event)) return undefined;
      const [stamp, button] = [getUint32(event[6]!, 40), getUint32(event[6]!, 56)];
      x.XFreeEventData(display, event);
      // The others are the wheel, and those that go back and forward.
      return button <= 3 ? { is: 'press', stamp: since(stamp) } : undefined;
    }
    default:
      return undefined;
  }
}

/** Until something comes from the server or from stdin. True if it is from stdin. */
const files = new Int32Array([0, 1, x.XConnectionNumber(display), 1]);
export function waits(ms: number): boolean {
  // Any call of Xlib can put events into its own queue, also XFlush, and `poll` knows nothing of those.
  if (hasMore()) return false;
  if (c.functions.poll(files, 2n, ms) < 0) process.exit(1);
  return files[1] !== 1;
}
export const finish = (): void => void x.XSync(display, 0);
