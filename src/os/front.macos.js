// Runs in osascript: osascript -l JavaScript front.macos.js <bundle of the browser>. Sees which app is in front, and gives
// the front back to it when the browser came by itself (FrontWatch in system.ts). It ends when its input does.
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
ObjC.import('stdlib');

/** So long after a click or a key the app that the person wants can take to come. */
const SOON = 1000;
/** So long after we gave the front back macOS can still do it. 500 ms were seen. */
const LATE = 1000;
/** Names of the system. */
const [OF_THE_PERSON, LEFT_DOWN, COMMAND, TAB, ON_SCREEN] = [1, 1, 0x100000, 48, 1];
/** In which layers windows are: from ordinary ones to questions, the menu bar, open menus. */
const [ORDINARY, QUESTION, MENU_BAR, MENU] = [0, 8, 24, 101];
const isDock = (app) => ObjC.unwrap(app.bundleIdentifier) === 'com.apple.dock';

// oxlint-disable-next-line no-unused-vars -- osascript calls it
function run([browser]) {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const me = $.NSProcessInfo.processInfo.processIdentifier;
  let had = null;
  // A window can cover the other app before the browser has ever had the keyboard.
  let its = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(browser).firstObject;
  let isInFront = ObjC.unwrap(workspace.frontmostApplication.bundleIdentifier) === browser;
  let said = false;
  let wanted = isInFront;
  let came = 0;
  let unwantedUntil = 0;
  let gave = 0;
  let looked = 0;
  let retryAt = 0;
  const sincePress = () => $.CGEventSourceSecondsSinceLastEventType(OF_THE_PERSON, LEFT_DOWN);
  let quiet = sincePress();
  let isSwitching = false;
  let goal = 'somewhere';
  let goes = 0;

  /** What is on the screen, from front to back. It takes 1 to 100 ms. */
  const windows = () => ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(ON_SCREEN, 0))) ?? [];
  /** Whose window is under the mouse. The Dock and what covers the whole screen without being seen do not count. */
  function ownerAtMouse() {
    const { x, y } = $.CGEventGetLocation($.CGEventCreate(null));
    const first = windows().find(({ kCGWindowLayer: layer, kCGWindowAlpha: alpha, kCGWindowBounds: at }) => {
      const counts = (layer >= ORDINARY && layer <= QUESTION) || layer === MENU_BAR || layer === MENU;
      return counts && alpha > 0 && x >= at.X && x < at.X + at.Width && y >= at.Y && y < at.Y + at.Height;
    });
    return first?.kCGWindowLayer === MENU_BAR ? had?.processIdentifier : first?.kCGWindowOwnerPID;
  }
  /**
   * The person goes to an app with a click, or with Command and Tab, for as long as they hold Command. macOS says how long
   * ago the last click was, so none is missed.
   */
  function seeWhereTo(time) {
    const isHeld = ($.CGEventSourceFlagsState(OF_THE_PERSON) & COMMAND) !== 0;
    isSwitching = isHeld && (isSwitching || $.CGEventSourceKeyState(OF_THE_PERSON, TAB));
    if (isSwitching) [goal, goes] = ['somewhere', time];
    const before = quiet;
    quiet = sincePress();
    if (quiet >= before) return;
    goal = 'somewhere';
    goes = time;
    const owner = ownerAtMouse();
    if (owner === undefined) return;
    if (owner === its?.processIdentifier) goal = 'browser';
    else if (owner === had?.processIdentifier) goal = 'had';
  }

  /**
   * The app has the front, and a window of the browser is over it: our extension put the person's window back over the
   * agents' just when the app came.
   */
  function isCovered(app) {
    const owners = windows()
      .filter(({ kCGWindowLayer: layer }) => layer === ORDINARY)
      .map(({ kCGWindowOwnerPID: owner }) => owner);
    return owners[0] === its?.processIdentifier && owners.includes(app.processIdentifier);
  }

  /** Every 20 ms, which costs 1% of a processor. The system's own message about it never arrives in osascript. */
  function look() {
    const app = workspace.frontmostApplication;
    const time = Date.now();
    seeWhereTo(time);
    const isOnTheWay = time - goes < SOON;
    if (app.processIdentifier === me) {
      if (had && !had.terminated && (!isOnTheWay || goal === 'had')) {
        had.activateWithOptions(2);
        gave = time;
      }
      return;
    }
    const was = isInFront;
    isInFront = ObjC.unwrap(app.bundleIdentifier) === browser;
    if (isInFront && !was) {
      came = time;
      if (isOnTheWay && goal === 'somewhere') [goal, goes] = ['browser', time];
    }
    wanted = isInFront && (wanted || (isOnTheWay && goal !== 'had'));
    // It arrives on the standard error.
    if (isInFront !== was || !said) console.log(isInFront ? 'here' : 'away');
    said = true;
    if (isInFront || app.processIdentifier !== had?.processIdentifier) retryAt = 0;
    if (isInFront) its = app;
    else {
      // There they are. On the way is the Dock.
      if (app.processIdentifier !== had?.processIdentifier && !isDock(app)) [goal, goes] = ['somewhere', 0];
      had = app;
    }
    // It can come several times in a row: our extension puts the person's window back over the agents'.
    if (was && !isInFront && time < unwantedUntil) unwantedUntil = Math.max(unwantedUntil, time + 600);
    // Again each time until it has worked: macOS forgets the wish while an app is still on its way to the front.
    if (isInFront && !wanted && had && time < unwantedUntil) {
      had.activateWithOptions(2);
      gave = time;
    }
    if (!isInFront && had && time < unwantedUntil && time - looked > 100 && !(isOnTheWay && goal === 'browser')) {
      looked = time;
      if (!isCovered(had)) retryAt = 0;
      else {
        // macOS can report success for seconds without raising an app that already has the keyboard. Give it
        // a fresh activation through this windowless helper only if the ordinary handoff has not worked.
        if (!retryAt) retryAt = time + 250;
        if (time >= retryAt && (!isOnTheWay || goal === 'had')) {
          // The window list can take long enough for the person to have switched in the meantime.
          if (workspace.frontmostApplication.processIdentifier !== had.processIdentifier || sincePress() < quiet)
            return;
          const helper = $.NSApplication.sharedApplication;
          helper.setActivationPolicy(1); // accessory, with no Dock icon
          helper.activateIgnoringOtherApps(true);
          retryAt = time + 600;
        }
        had.activateWithOptions(2);
        gave = time;
      }
    }
    if (!isInFront && goal === 'browser' && gave <= goes && time - gave < LATE) its.activateWithOptions(2);
  }
  function unwanted() {
    if (wanted || (isInFront && Date.now() - came > 1000)) return;
    if (Date.now() >= unwantedUntil) retryAt = 0;
    unwantedUntil = Date.now() + 3000;
    look();
  }

  const input = $.NSFileHandle.fileHandleWithStandardInput;
  ObjC.registerSubclass({
    name: 'TabctlFront',
    methods: {
      'look:': {
        types: ['void', ['id']],
        implementation: () => {
          look();
          listener.performSelectorWithObjectAfterDelay('look:', null, 0.02);
        },
      },
      'heard:': {
        types: ['void', ['id']],
        implementation: () => {
          // big numbers come as text here
          if (Number(input.availableData.length) === 0) $.exit(0);
          unwanted();
          // oxlint-disable-next-line no-unused-expressions -- this calls it
          input.waitForDataInBackgroundAndNotify;
        },
      },
    },
  });
  const listener = $.TabctlFront.alloc.init;
  const heard = 'NSFileHandleDataAvailableNotification';
  $.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(listener, 'heard:', heard, input);
  // oxlint-disable-next-line no-unused-expressions -- this calls it
  input.waitForDataInBackgroundAndNotify;
  look();
  listener.performSelectorWithObjectAfterDelay('look:', null, 0.02);
  console.log('ready');
  // oxlint-disable-next-line no-unused-expressions -- this calls it
  $.NSRunLoop.currentRunLoop.run;
}
