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
  /** Windows of agents, and when each came over those of the person last. */
  const agents = new Map();
  /**
   * Nobody aims at what has been there for less. So a click on a window of agents that has just come up was for what it came
   * over. Without that, it was for the part of it that shows.
   */
  const AIM = 300;
  /** When each window of the browser was seen first. */
  const seen = new Map();
  let listed = 0;
  function list(time) {
    if (time - listed < AIM) return;
    listed = time;
    for (const { kCGWindowNumber: name, kCGWindowOwnerName: owner } of ordinary())
      if (owner === 'Google Chrome' && !seen.has(name)) seen.set(name, time);
  }
  const isNew = ({ kCGWindowNumber: name, kCGWindowOwnerName: owner }, time) =>
    owner === 'Google Chrome' && name !== home.window && time - (agents.get(name) ?? seen.get(name) ?? time) < AIM;
  /** What the person clicked. The Dock and what covers the whole screen without being seen do not count. */
  function underMouse(time) {
    const { x, y } = $.CGEventGetLocation($.CGEventCreate(null));
    const all = windows().filter(({ kCGWindowLayer: layer, kCGWindowAlpha: alpha, kCGWindowBounds: at }) => {
      const counts = (layer >= ORDINARY && layer <= QUESTION) || layer === MENU_BAR || layer === MENU;
      return counts && alpha > 0 && x >= at.X && x < at.X + at.Width && y >= at.Y && y < at.Y + at.Height;
    });
    const [first] = all;
    if (!first || !isNew(first, time)) return first;
    return all.find((one) => !agents.has(one.kCGWindowNumber) && !isNew(one, time)) ?? first;
  }

  let now = workspace.frontmostApplication;
  /**
   * Where the person is: they clicked there, or picked it, or nobody else brought it. Of the browser also the window, as far
   * as it is known.
   */
  let home = { app: now, window: isBrowser(now) ? topOf(now) : undefined };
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
   * that of the agents, and the extension tells of that. If it does not, this is how long the app waits.
   */
  let [returnsFrom, returnsUntil] = [0, 0];
  const WAITS = 300;
  /** Until it has it. What comes to the front of the browser meanwhile is our doing. */
  let isReturning = false;
  /** When the app in front came. */
  let cameAt = 0;
  let looked = 0;
  let retryAt = 0;

  const isGone = ({ app }) => app.terminated || app.hidden;
  function isIn(app, window, isSure) {
    before = isSure ? null : home;
    home = { app, window };
    [picked, returnsUntil, retryAt, isReturning] = [0, 0, 0, false];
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
    const window = underMouse(time);
    // The menu bar is that of the app in front.
    if (window?.kCGWindowLayer === MENU_BAR) return;
    const app = window && $.NSRunningApplication.runningApplicationWithProcessIdentifier(window.kCGWindowOwnerPID);
    if (!app?.processIdentifier) return void (picked = time);
    clicked = time;
    const isSame = app.processIdentifier === home.app.processIdentifier;
    isIn(app, window.kCGWindowLayer === ORDINARY ? window.kCGWindowNumber : isSame ? home.window : undefined, true);
    // The click went to another one, which has the front now.
    if (!isBrowser(app)) returns(time, 0);
    else if (home.window !== undefined && topOf(app) !== home.window) {
      const its = ordinary().find(({ kCGWindowNumber: name }) => name === home.window);
      if (its) console.log(`bring ${placeOf(its)}`);
    }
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
    if (!isCovered(app)) return void ([retryAt, returnsUntil, isReturning] = [0, 0, false]);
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
      [now, cameAt] = [app, time];
      if (app.processIdentifier === home.app.processIdentifier) isReturning = false;
      const isPicked = !isSwitching && time - picked < SOON;
      if (app.processIdentifier !== home.app.processIdentifier && !isDock(app)) {
        // Of another app it is not for us to say who brought it. And when theirs goes, macOS picks the next one.
        if (!isBrowser(app) || isPicked || isGone(home)) isIn(app, undefined, true);
        // A link that they clicked in another app comes to the browser too. The extension knows which it is.
        else if (time < unwantedUntil && time - clicked > SOON) returns(time, WAITS);
      }
    }
    if (time >= returnsFrom && time < returnsUntil && !isBrowser(home.app)) givesBack(time);
    list(time);
  }
  function returns(time, ms) {
    isReturning = true;
    [returnsFrom, returnsUntil] = [time + ms, time + TRIES];
  }

  const placeOf = ({ kCGWindowBounds: { X, Y, Width, Height } }) => [X, Y, Width, Height].map(Math.round).join(' ');
  /** `place`: of the window in question. The browser can tell of it when another one is in front already. */
  function whose(kind, place) {
    look();
    const time = Date.now();
    if (!isBrowser(now)) return 'away';
    const its = ordinary().filter(({ kCGWindowOwnerPID: owner }) => owner === now.processIdentifier);
    const window = its.find((one) => placeOf(one) === place)?.kCGWindowNumber;
    if (window === undefined) return 'away';
    const orderOf = (name) => its.findIndex(({ kCGWindowNumber: other }) => other === name);
    // A question of the browser, such as the one before it prints, is a window over both.
    const isOverTheirs = orderOf(home.window) < 0 || orderOf(window) < orderOf(home.window);
    const isThere = () => isBrowser(home.app) && (home.window === undefined || home.window === window);
    if (kind === 'agents') agents.set(window, time);
    // It came by itself after all.
    if (kind !== 'persons' && isThere() && before && !isGone(before)) [home, before] = [before, null];
    // What they did after it came counts more.
    const isLater = isBrowser(home.app) ? time - clicked > SOON / 5 : cameAt > clicked;
    if (kind === 'persons' && !isThere() && isOverTheirs && !isReturning && isLater) isIn(now, window, false);
    if (isThere()) {
      home.window = window;
      return 'person';
    }
    if (isBrowser(home.app)) {
      const theirs = its.find(({ kCGWindowNumber: name }) => name === home.window);
      return isOverTheirs && theirs ? `back ${placeOf(theirs)}` : 'away';
    }
    // Their window of the browser belongs over that of the agents, and then their app over both.
    const isOver = kind === 'agents';
    if (isOver || isReturning || kind === 'pressed') returns(time, isOver ? WAITS : 0);
    look();
    return isOver ? 'back' : 'away';
  }

  const input = $.NSFileHandle.fileHandleWithStandardInput;
  let rest = '';
  function hears(text) {
    const lines = (rest + text).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const [what, kind, ...place] = line.split(' ');
      if (what === 'whose') console.log(whose(kind, place.join(' ')));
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
