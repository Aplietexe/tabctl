// Runs in osascript: the person's hands on macOS (hands.ts). One line in, one line out.
ObjC.import('AppKit');
ObjC.import('CoreGraphics');

const CODES = Object.fromEntries(
  Object.entries({
    a: 0,
    s: 1,
    d: 2,
    f: 3,
    h: 4,
    g: 5,
    z: 6,
    x: 7,
    c: 8,
    v: 9,
    b: 11,
    q: 12,
    w: 13,
    e: 14,
    r: 15,
    y: 16,
    t: 17,
    1: 18,
    2: 19,
    3: 20,
    4: 21,
    6: 22,
    5: 23,
    9: 25,
    7: 26,
    '-': 27,
    8: 28,
    0: 29,
    o: 31,
    u: 32,
    i: 34,
    p: 35,
    l: 37,
    j: 38,
    k: 40,
    n: 45,
    m: 46,
    Tab: 48,
    Space: 49,
    Backspace: 51,
    Escape: 53,
    Shift: 56,
    Command: 55,
    F9: 101,
    '!': 18,
  }),
);
const SHIFT = 0x20000;
const COMMAND = 0x100000;
const HID = 0;
const pause = (ms) => $.NSThread.sleepForTimeInterval(ms / 1000);
/** With the keys that are held. Else macOS takes them from what it knows by now, and Shift can still be among them. */
function post(event, flags = 0) {
  $.CGEventSetFlags(event, flags);
  $.CGEventPost(HID, event);
}

let at = $.CGPointMake(0, 0);
/** A move is another event then, and without it the page hears that the button is up. */
let isDown = false;
function mouse(type, clicks) {
  const event = $.CGEventCreateMouseEvent(null, type, at, 0);
  // which click of a double click it is
  if (clicks) $.CGEventSetIntegerValueField(event, 1, clicks);
  post(event);
}
/** `letter`: what it writes, whatever the keyboard of this Mac is. Nothing for keys that write none. */
function key(code, down, shift, letter = '') {
  const event = $.CGEventCreateKeyboardEvent(null, code, down);
  if (letter.length === 1) {
    const signs = Ref('unsigned short');
    signs[0] = letter.charCodeAt(0);
    $.CGEventKeyboardSetUnicodeString(event, 1, signs);
  }
  post(event, shift ? SHIFT : 0);
}
function press(name) {
  const [held, ...rest] = name.split(':');
  const letter = rest.join(':');
  const code = CODES[letter] ?? CODES[letter.toLowerCase()];
  if (code === undefined) throw Error(`no key for ${letter}`);
  const shift = held === 'shift';
  if (shift) key(CODES.Shift, true, true);
  key(code, true, shift, letter);
  key(code, false, shift, letter);
  if (shift) key(CODES.Shift, false, false);
}

/** Everything on the screen, from front to back. Ordinary windows are in layer 0. */
const windows = () => ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0)));
/** The system tells who is in front only while the loop runs. */
function inFront() {
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.003));
  return $.NSWorkspace.sharedWorkspace.frontmostApplication;
}
const nameOf = (app) => ObjC.unwrap(app.bundleIdentifier) ?? '';

const does = {
  move(x, y) {
    at = $.CGPointMake(Number(x), Number(y));
    mouse(isDown ? 6 : 5);
  },
  click(times) {
    for (let count = 1; count <= Number(times); count++) {
      mouse(1, count);
      mouse(2, count);
      if (count < Number(times)) pause(60);
    }
  },
  button(way) {
    isDown = way === 'down';
    mouse(isDown ? 1 : 2, 1);
  },
  wheel(way) {
    // one notch, in lines
    post($.CGEventCreateScrollWheelEvent(null, 1, 1, way === 'down' ? -3 : 3));
  },
  keys(ms, ...names) {
    for (const name of names) {
      press(name);
      if (Number(ms)) pause(Number(ms));
    }
  },
  switches() {
    post($.CGEventCreateKeyboardEvent(null, CODES.Command, true), COMMAND);
    post($.CGEventCreateKeyboardEvent(null, CODES.Tab, true), COMMAND);
    // Nobody is faster.
    pause(50);
    post($.CGEventCreateKeyboardEvent(null, CODES.Tab, false), COMMAND);
    pause(30);
    post($.CGEventCreateKeyboardEvent(null, CODES.Command, false));
  },
  front() {
    // Asked once: it can be another one a moment later.
    const app = inFront();
    const [top] = windows().filter((window) => window.kCGWindowLayer === 0);
    // A new app is in front before its window is.
    const under = top?.kCGWindowOwnerPID === app.processIdentifier ? '' : `, behind ${top?.kCGWindowOwnerName}`;
    return `${nameOf(app)}${under} ${top?.kCGWindowNumber}`;
  },
  /** The place of the window in front, and its size. */
  place() {
    const { X, Y, Width, Height } = windows().find((window) => window.kCGWindowLayer === 0).kCGWindowBounds;
    return [X, Y, Width, Height].join(' ');
  },
  windows() {
    const { processIdentifier } = inFront();
    return windows().filter((window) => window.kCGWindowOwnerPID === processIdentifier).length;
  },
};

const output = $.NSFileHandle.fileHandleWithStandardOutput;
function sayLine(text) {
  output.writeData($(`${text}\n`).dataUsingEncoding($.NSUTF8StringEncoding));
}

/** Says each time that another window comes to the front, until it is ended. */
function follow() {
  let before;
  for (;;) {
    const now = does.front();
    if (now !== before) sayLine(JSON.stringify({ at: Date.now(), window: now }));
    before = now;
  }
}

/** Says each time that another app comes to the front, until it is ended. */
function watch() {
  const start = Date.now();
  let before;
  for (;;) {
    const now = nameOf(inFront());
    if (now !== before) sayLine(JSON.stringify({ at: Date.now() - start, app: now }));
    before = now;
  }
}

// oxlint-disable-next-line no-unused-vars -- osascript calls it
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput;
  let rest = '';
  for (;;) {
    const data = input.availableData;
    // big numbers come as text here
    if (Number(data.length) === 0) return;
    const lines = (rest + ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding))).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const [what, ...args] = line.split(' ');
      try {
        if (what === 'watch') {
          sayLine('ok');
          watch();
        }
        if (what === 'follow') {
          sayLine('ok');
          follow();
        }
        sayLine(does[what](...args) ?? 'ok');
      } catch (error) {
        sayLine(`failed: ${String(error)}`);
      }
    }
  }
}
