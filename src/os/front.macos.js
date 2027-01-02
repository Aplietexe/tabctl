// Knows where the person is, and gives them the front back when Chrome came by itself. Ends with its input.
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
ObjC.import('stdlib');

/** What a click leads to can take so long to come. */
const SOON = 1000;
/** macOS can take so long to do it, or refuse. */
const TRIES = 3000;
/** Names of the system. */
const [OF_THE_PERSON, LEFT_DOWN, COMMAND, TAB, ON_SCREEN] = [1, 1, 0x100000, 48, 1];
/** In which layers windows are: from ordinary ones to questions, the menu bar, open menus. */
const [ORDINARY, QUESTION, MENU_BAR, MENU] = [0, 8, 24, 101];
const isDock = (app) => ObjC.unwrap(app.bundleIdentifier) === 'com.apple.dock';
const isBrowser = (app) => ObjC.unwrap(app.bundleIdentifier) === 'com.google.Chrome';

// oxlint-disable-next-line no-unused-vars -- osascript calls it
function run() {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const me = $.NSProcessInfo.processInfo.processIdentifier;
  const sincePress = () => $.CGEventSourceSecondsSinceLastEventType(OF_THE_PERSON, LEFT_DOWN);

  /** What is on the screen, from front to back. It takes 1 to 100 ms. */
  const windows = () => ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(ON_SCREEN, 0))) ?? [];
  const ordinary = () => windows().filter(({ kCGWindowLayer: layer }) => layer === ORDINARY);
  /** The highest window of this app. */
  const topOf = (app) =>
    ordinary().find(({ kCGWindowOwnerPID: owner }) => owner === app.processIdentifier)?.kCGWindowNumber;
  /** Which window is under the mouse. The Dock and what covers the whole screen without being seen do not count. */
  function underMouse() {
    const { x, y } = $.CGEventGetLocation($.CGEventCreate(null));
    return windows().find(({ kCGWindowLayer: layer, kCGWindowAlpha: alpha, kCGWindowBounds: at }) => {
      const counts = (layer >= ORDINARY && layer <= QUESTION) || layer === MENU_BAR || layer === MENU;
      return counts && alpha > 0 && x >= at.X && x < at.X + at.Width && y >= at.Y && y < at.Y + at.Height;
    });
  }

  let now = workspace.frontmostApplication;
  /**
   * Where the person is: they clicked there, or picked it, or nobody else brought it. Of the browser also the window, as far
   * as it is known.
   */
  let home = { app: now, window: undefined };
  /** Where they were, as long as only the extension has said that they are in `home`. An agent can have been it after all. */
  let before = null;
  let clicked = 0;
  /** When they picked something in the Dock, or let go of Command. The next app that comes is the one. */
  let picked = 0;
  let isSwitching = false;
  let quiet = sincePress();
  /** A page of an agent is about to open something. Until then whatever comes from the browser goes back at once. */
  let unwantedUntil = 0;
  /**
   * The app of the person is to have the front again, from then until then. First the browser brings the person's window over
   * that of the agents. That is the next that the extension tells of.
   */
  let [returnsFrom, returnsUntil] = [0, 0];
  /** If it does not. */
  const WINDOW = 300;
  let looked = 0;
  let retryAt = 0;

  const isGone = ({ app }) => app.terminated || app.hidden;
  function isIn(app, window, isSure) {
    before = isSure ? null : home;
    home = { app, window };
    [picked, returnsUntil, retryAt] = [0, 0, 0];
  }
  /** macOS says how long ago the last click was, so none is missed. */
  function seesHands(time) {
    const isHeld = ($.CGEventSourceFlagsState(OF_THE_PERSON) & COMMAND) !== 0;
    const was = isSwitching;
    isSwitching = isHeld && (isSwitching || $.CGEventSourceKeyState(OF_THE_PERSON, TAB));
    if (was && !isSwitching) picked = time;
    const since = quiet;
    quiet = sincePress();
    if (quiet >= since) return;
    const window = underMouse();
    // The menu bar is that of the app in front.
    if (window?.kCGWindowLayer === MENU_BAR) return;
    const app = window && $.NSRunningApplication.runningApplicationWithProcessIdentifier(window.kCGWindowOwnerPID);
    if (!app?.processIdentifier) return void (picked = time);
    clicked = time;
    const isSame = app.processIdentifier === home.app.processIdentifier;
    isIn(app, window.kCGWindowLayer === ORDINARY ? window.kCGWindowNumber : isSame ? home.window : undefined, true);
  }

  /** The app has the front, and a window of the browser is over it. */
  function isCovered(app) {
    const owners = ordinary().map(({ kCGWindowOwnerPID: owner }) => owner);
    const [first] = owners;
    if (first === app.processIdentifier || !owners.includes(app.processIdentifier)) return false;
    return isBrowser($.NSRunningApplication.runningApplicationWithProcessIdentifier(first));
  }
  /** Again each time until it has worked: macOS forgets the wish while an app is still on its way to the front. */
  function givesBack(time) {
    const { app } = home;
    if (now.processIdentifier !== app.processIdentifier) return void app.activateWithOptions(2);
    if (time - looked < 100) return;
    looked = time;
    if (!isCovered(app)) return void ([retryAt, returnsUntil] = [0, 0]);
    // macOS can report success for seconds without raising an app that already has the keyboard. Give it
    // a fresh activation through this windowless helper only if the ordinary handoff has not worked.
    if (!retryAt) retryAt = time + 250;
    if (time >= retryAt) {
      // The window list can take long enough for the person to have switched in the meantime.
      if (workspace.frontmostApplication.processIdentifier !== app.processIdentifier || sincePress() < quiet) return;
      const helper = $.NSApplication.sharedApplication;
      helper.setActivationPolicy(1); // accessory, with no Dock icon
      helper.activateIgnoringOtherApps(true);
      retryAt = time + 600;
    }
    app.activateWithOptions(2);
  }

  /** Every 20 ms, which costs 1% of a processor. The system's own message about it never arrives in osascript. */
  function look() {
    const time = Date.now();
    seesHands(time);
    const app = workspace.frontmostApplication;
    if (app.processIdentifier === me) return void home.app.activateWithOptions(2);
    if (app.processIdentifier !== now.processIdentifier) {
      now = app;
      const isPicked = !isSwitching && time - picked < SOON;
      if (app.processIdentifier !== home.app.processIdentifier && !isDock(app)) {
        // Of another app it is not for us to say who brought it. And when theirs goes, macOS picks the next one.
        if (!isBrowser(app) || isPicked || isGone(home)) isIn(app, undefined, true);
        // A link that they clicked in another app comes to the browser too. The extension knows which it is.
        else if (time < unwantedUntil && time - clicked > SOON) returns(time);
      }
    }
    if (time >= returnsFrom && time < returnsUntil && !isBrowser(home.app)) givesBack(time);
  }
  function returns(time) {
    if (time < returnsUntil) return;
    [returnsFrom, returnsUntil] = [time + WINDOW, time + TRIES];
  }

  function whose(byAgents) {
    look();
    if (!isBrowser(now)) return 'away 0';
    if (!isBrowser(home.app) && Date.now() < returnsUntil) {
      returnsFrom = 0;
      look();
      return 'away 0';
    }
    const top = topOf(now) ?? 0;
    const isThere = () =>
      home.app.processIdentifier === now.processIdentifier && (home.window === undefined || home.window === top);
    // It came by itself after all.
    if (byAgents && isThere() && before && !isGone(before)) isIn(before.app, before.window, true);
    if (!byAgents && !isThere()) isIn(now, top, false);
    if (isThere()) {
      home.window = top;
      return `person ${top}`;
    }
    if (isBrowser(home.app)) return `back ${home.window}`;
    returns(Date.now());
    return 'back 0';
  }

  const input = $.NSFileHandle.fileHandleWithStandardInput;
  let rest = '';
  function hears(text) {
    const lines = (rest + text).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      if (line.startsWith('whose')) console.log(whose(line.endsWith('agents')));
      else unwantedUntil = Date.now() + TRIES;
    }
  }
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
          const data = input.availableData;
          // big numbers come as text here
          if (Number(data.length) === 0) $.exit(0);
          hears(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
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
