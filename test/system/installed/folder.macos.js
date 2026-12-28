// Runs in osascript: chooses a folder in the window that a browser has opened for that, as the person does who presses
// Command+Shift+G and pastes its path. Prints which app had the front before and after it was given to the browser.
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
const pause = (seconds) => $.NSThread.sleepForTimeInterval(seconds);
const RETURN = 36;
const G = 5;
const V = 9;
const COMMAND = 0x100000;
const SHIFT = 0x20000;
function key(code, flags) {
  for (const down of [true, false]) {
    const event = $.CGEventCreateKeyboardEvent(null, code, down);
    $.CGEventSetFlags(event, flags);
    $.CGEventPost(0, event);
  }
  pause(0.02);
}
// oxlint-disable-next-line no-unused-vars -- osascript calls it
function run([folder]) {
  pause(2);
  const front = () => ObjC.unwrap($.NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier);
  const before = front();
  const chrome = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.google.Chrome');
  for (const app of ObjC.unwrap(chrome)) app.activateWithOptions(2);
  pause(1);
  key(G, COMMAND | SHIFT);
  pause(1);
  const board = $.NSPasteboard.generalPasteboard;
  // oxlint-disable-next-line no-unused-expressions -- to name a method without arguments is to call it here
  board.clearContents;
  board.setStringForType($(folder), $.NSPasteboardTypeString);
  key(V, COMMAND);
  pause(1);
  key(RETURN, 0);
  pause(1);
  key(RETURN, 0);
  return `${before}, ${front()}`;
}
