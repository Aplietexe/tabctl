// Knows where the person is, and gives them the front back when Chrome came by itself. Ends with its input.
ObjC.import('AppKit');
ObjC.import('CoreGraphics');
ObjC.import('stdlib');

/** What a click leads to can take so long to come. */
const SOON = 1000;
/** macOS can take so long to do it, or refuse. */
const TRIES = 3000;
/** Names of the system. */
const [OF_THE_PERSON, COMMAND, TAB, ON_SCREEN] = [1, 0x100000, 48, 1];
/** Of the mouse: left, right, another one. */
const ANY_BUTTON_DOWN = (1 << 1) | (1 << 3) | (1 << 25);
/** In which layers windows are: from ordinary ones to questions, the menu bar, open menus. */
const [ORDINARY, QUESTION, MENU_BAR, MENU] = [0, 8, 24, 101];
const isDock = (app) => ObjC.unwrap(app.bundleIdentifier) === 'com.apple.dock';
const isBrowser = (app) => ObjC.unwrap(app.bundleIdentifier) === 'com.google.Chrome';

// oxlint-disable-next-line no-unused-vars -- osascript calls it
function run() {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const me = $.NSProcessInfo.processInfo.processIdentifier;

  /** What is on the screen, from front to back. It takes 1 to 100 ms. */
  const windows = () => ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(ON_SCREEN, 0))) ?? [];
  const ordinary = () => windows().filter(({ kCGWindowLayer: layer }) => layer === ORDINARY);
  /** The highest window of this app. */
  const topOf = (app) =>
    ordinary().find(({ kCGWindowOwnerPID: owner }) => owner === app.processIdentifier)?.kCGWindowNumber;
  /** Windows of agents. */
  const agents = new Set();
  /**
   * Nobody aims at what has been there for less. So a click on a window of agents that has just come up was for what it came
   * over. Without that, it was for the part of it that shows.
   */
  const AIM = 300;
  /** When each window of the browser was seen first, and when it was last seen under another one. */
  const [seen, lowAt] = [new Map(), new Map()];
  let listed = 0;
  function list(time) {
    if (time - listed < (time < activeUntil ? AGAIN : AIM)) return;
    listed = time;
    const its = ordinary().filter(({ kCGWindowOwnerName: owner }) => owner === 'Google Chrome');
    for (const [i, { kCGWindowNumber: name }] of its.entries()) {
      if (!seen.has(name)) seen.set(name, time);
      if (i > 0) lowAt.set(name, time);
    }
  }
  const cameUp = (name, time) => (agents.has(name) ? lowAt.get(name) : undefined) ?? seen.get(name) ?? time;
  const isNew = ({ kCGWindowNumber: name, kCGWindowOwnerName: owner }, time) =>
    owner === 'Google Chrome' && name !== home.window && time - cameUp(name, time) < AIM;
  /** What the person clicked. The Dock and what covers the whole screen without being seen do not count. */
  function at({ x, y }, time) {
    const all = windows().filter(({ kCGWindowLayer: layer, kCGWindowAlpha: alpha, kCGWindowBounds: its }) => {
      const counts = (layer >= ORDINARY && layer <= QUESTION) || layer === MENU_BAR || layer === MENU;
      return counts && alpha > 0 && x >= its.X && x < its.X + its.Width && y >= its.Y && y < its.Y + its.Height;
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
  /** When the app in front came, and when the person last showed where they are. What is newer counts. */
  let [cameAt, sureAt] = [0, 0];
  let clicked = 0;
  /** When they picked something in the Dock or a menu, or let go of Command. The next window that comes is the one. */
  let picked = 0;
  let isSwitching = false;
  /** A menu of the browser also has the windows that are under others. */
  let isOfMenu = false;
  /**
   * The window of the browser that they were in last. Who picks an app means that one, whatever has come over it since. Agents'
   * windows come and go while nobody looks.
   */
  let lastIn = home.window;
  /** A page of an agent is about to open something. Until then whatever comes from the browser goes back at once. */
  let unwantedUntil = 0;
  /** What is in front came because of an agent, or of us. Until the person shows that they are there, they are in `home`. */
  let isOurs = false;
  /**
   * `home` is to have the front again, from then until then. First the browser brings the person's window over that of the
   * agents, and the extension tells of that. If it does not, this is how long their app waits.
   */
  let [returnsFrom, returnsUntil] = [0, 0];
  const [WAITS, SETTLES] = [200, 50];
  /**
   * When we last asked for each app, and for which window of the browser. macOS can do it so much later, and the person can
   * be somewhere else by then. So what comes because of that says nothing of them.
   */
  const askedAt = new Map();
  let askedFor;
  const DELAY = 1000;
  const AGAIN = 100;
  let looked = 0;
  let retryAt = 0;

  const isGone = ({ app }) => app.terminated || app.hidden;
  const isPressing = () => Number($.NSEvent.pressedMouseButtons) !== 0;
  /** As this look began. Whoever selects something holds the button for long. */
  let wasPressing = false;
  const isSame = (one, other) => one.processIdentifier === other.processIdentifier;
  const wasAsked = (app, time) => time - (askedAt.get(app.processIdentifier) ?? 0) < DELAY;
  /** `at`: when the person showed it. Nothing if only the extension says so. */
  function isIn(app, window, at) {
    before = at ? null : { ...home, lastIn };
    home = { app, window };
    if (isBrowser(app) && window !== undefined) lastIn = window;
    if (at) sureAt = at;
    [picked, returnsUntil, retryAt, isOurs] = [0, 0, 0, false];
  }
  /** The app in front is not where the person is. */
  function returns(time, ms) {
    isOurs = true;
    [returnsFrom, returnsUntil] = [time + ms, time + TRIES];
  }
  function picks(time, isInMenu) {
    [picked, isOfMenu] = [time, isInMenu];
  }
  /** Command with Tab. */
  function keys(time) {
    const isHeld = ($.CGEventSourceFlagsState(OF_THE_PERSON) & COMMAND) !== 0;
    const was = isSwitching;
    isSwitching = isHeld && (isSwitching || $.CGEventSourceKeyState(OF_THE_PERSON, TAB));
    if (was && !isSwitching) picks(time, false);
  }
  function click(place) {
    const time = Date.now();
    const window = at(place, time);
    // The menu bar is that of the app in front.
    if (window?.kCGWindowLayer === MENU_BAR) return;
    const app = window && $.NSRunningApplication.runningApplicationWithProcessIdentifier(window.kCGWindowOwnerPID);
    if (!app?.processIdentifier) return picks(time, false);
    clicked = time;
    const isWindow = window.kCGWindowLayer === ORDINARY;
    isIn(app, isWindow ? window.kCGWindowNumber : isSame(app, home.app) ? home.window : undefined, time);
    if (!isWindow && isBrowser(app)) picks(time, true);
    // The click went to another one, which has the front now.
    if (!isBrowser(app)) returns(time, 0);
    else if (isWindow && topOf(app) !== home.window) brings(time);
    // macOS brings it along, unless it is just doing what we asked for before.
    else if (!isSame(now, app)) returns(time, AGAIN);
  }
  /** Only the browser can choose among its windows. */
  function brings(time) {
    const its = ordinary().find(({ kCGWindowNumber: name }) => name === home.window);
    if (!its) return false;
    asks(home, time);
    console.log(`bring ${placeOf(its)}`);
    return true;
  }
  function asks({ app, window }, time) {
    askedAt.set(app.processIdentifier, time);
    if (isBrowser(app)) askedFor = window;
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
    if (!isSame(now, app)) {
      if (time - (askedAt.get(app.processIdentifier) ?? 0) < AGAIN) return;
      if (isBrowser(app) && brings(time)) return;
      asks(home, time);
      return void app.activateWithOptions(2);
    }
    // The extension asks about each window of the browser.
    if (isBrowser(app)) return void ([returnsUntil, isOurs] = [0, false]);
    if (time - looked < AGAIN) return;
    looked = time;
    if (!isCovered(app)) return void ([retryAt, returnsUntil, isOurs] = [0, 0, false]);
    // macOS can report success for seconds without raising an app that already has the keyboard. Give it
    // a fresh activation through this windowless helper only if the ordinary handoff has not worked.
    if (!retryAt) retryAt = time + AGAIN;
    if (time >= retryAt) {
      // The window list can take long enough for the person to have switched in the meantime.
      if (!isSame(workspace.frontmostApplication, app) || (isPressing() && !wasPressing)) return;
      const helper = $.NSApplication.sharedApplication;
      helper.setActivationPolicy(1); // accessory, with no Dock icon
      helper.activateIgnoringOtherApps(true);
      retryAt = time + 600;
    }
    asks(home, time);
    app.activateWithOptions(2 | 1); // all its windows
  }

  /** Another app is in front. */
  function came(app, time) {
    now = app;
    // What a click leads to takes longer than that.
    cameAt = time - 2 * EACH < sureAt ? sureAt - 1 : time;
    isOurs = false;
    if (isSame(app, home.app) || isDock(app)) return;
    // When theirs goes, macOS picks the next one.
    const isPicked = !isSwitching && time - picked < SOON;
    if (isPicked || isGone(home)) isIn(app, undefined, time);
    else if (wasAsked(app, time)) returns(time, isBrowser(app) ? WAITS : 0);
    // Of another app it is not for us to say who brought it.
    else if (!isBrowser(app)) isIn(app, undefined, time);
    // A link that they clicked in another app comes to the browser too. The extension knows which it is.
    else if (time < unwantedUntil && time - clicked > SOON) returns(time, WAITS);
  }

  /** The system's own message about another app in front never arrives in osascript. Looking costs 1% of a processor. */
  const EACH = 20;
  function look() {
    const time = Date.now();
    wasPressing = isPressing();
    keys(time);
    const app = workspace.frontmostApplication;
    if (app.processIdentifier === me) return void home.app.activateWithOptions(2);
    if (!isSame(app, now)) came(app, time);
    answers(time);
    checks(time);
    if (time >= returnsFrom && time < returnsUntil) givesBack(time);
    list(time);
  }

  /** The extension can ask about a window before macOS says that the browser is in front. */
  const questions = [];
  const LATE = 200;
  function answers(time) {
    while (questions.length > 0 && (isBrowser(now) || time - questions[0].at > LATE))
      console.log(whose(questions.shift(), time));
  }
  const placeOf = ({ kCGWindowBounds: { X, Y, Width, Height } }) => [X, Y, Width, Height].map(Math.round).join(' ');
  /**
   * `place`: of the window in question. What is over what on the screen decides nothing here: that list can be older than the
   * question, and nobody would ask again.
   */
  function whose({ kind, place }, time) {
    if (!isBrowser(now)) return kind === 'agents' && uncovers(time) ? 'back' : 'away';
    if (kind !== 'persons') activeUntil = time + TRIES;
    const its = ordinary().filter(({ kCGWindowOwnerPID: owner }) => owner === now.processIdentifier);
    const window = its.find((one) => placeOf(one) === place)?.kCGWindowNumber;
    const isAgents = kind === 'agents';
    if (isAgents && window !== undefined) agents.add(window);
    const isMeant = !isAgents || window === lastIn;
    const isThere = () => isBrowser(home.app) && (home.window === undefined ? isMeant : home.window === window);
    // It came by itself after all.
    if (kind !== 'persons' && isThere() && before && !isGone(before))
      [home, lastIn, before] = [before, before.lastIn, null];
    if (isBrowser(home.app) && time - picked < SOON && (isMeant || isOfMenu)) isIn(now, window, time);
    if (kind === 'persons' && !isThere() && !isOurs) {
      // The browser tells of it a little later.
      const at = isBrowser(home.app) ? (window === askedFor && wasAsked(now, time) ? 0 : time - LATE) : cameAt;
      if (at > sureAt) isIn(now, window);
    }
    if (isThere()) {
      if (window !== undefined) lastIn = home.window = window;
      return 'person';
    }
    if (isBrowser(home.app)) {
      asks(home, time);
      const theirs = its.find(({ kCGWindowNumber: name }) => name === home.window);
      return theirs ? `back ${placeOf(theirs)}` : 'back';
    }
    // Their app lands under it if both come at once.
    if (!isAgents) return (returns(time, SETTLES), 'away');
    // Their window of the browser belongs over that of the agents, and then their app over both.
    asks({ app: now }, time);
    returns(time, WAITS);
    return 'back';
  }

  /**
   * The person is in another app, and a window of agents is over theirs of the browser. They would find it there later. Only
   * the browser can change that, and it comes to the front for it.
   */
  function uncovers(time) {
    const top = ordinary().find(({ kCGWindowOwnerName: owner }) => owner === 'Google Chrome');
    if (!agents.has(top?.kCGWindowNumber)) return false;
    asks({ app: $.NSRunningApplication.runningApplicationWithProcessIdentifier(top.kCGWindowOwnerPID) }, time);
    return true;
  }
  /** An agent did something not long ago. */
  let activeUntil = 0;
  /**
   * The browser does not tell the extension each time that a window of it comes to the front. Then nobody asks whose it is. So
   * the helper looks itself, and lets the extension ask: that one knows all windows.
   */
  let [checkedAt, toldAt, told] = [0, 0, ''];
  function checks(time) {
    if (time > activeUntil || time - checkedAt < AGAIN || !isBrowser(now)) return;
    checkedAt = time;
    const top = topOf(now);
    if (isBrowser(home.app) ? top === home.window : isOurs) return;
    const what = `${top} ${home.window}`;
    const isAgain = what === told && time - toldAt < SOON;
    if (isAgain && time - toldAt < 3 * AGAIN) return;
    [told, toldAt] = [what, time];
    // The browser can also take theirs for the one in front while another is over it.
    if (!isAgain || !isBrowser(home.app) || !brings(time)) console.log('ask');
  }

  const input = $.NSFileHandle.fileHandleWithStandardInput;
  let rest = '';
  function hears(text) {
    const lines = (rest + text).split('\n');
    rest = lines.pop();
    for (const line of lines) {
      const [what, kind, ...place] = line.split(' ');
      if (what === 'whose') questions.push({ kind, place: place.join(' '), at: Date.now() });
      else activeUntil = unwantedUntil = Date.now() + TRIES;
    }
  }
  ObjC.registerSubclass({
    name: 'TabctlFront',
    methods: {
      'look:': {
        types: ['void', ['id']],
        implementation: () => {
          look();
          listener.performSelectorWithObjectAfterDelay('look:', null, EACH / 1000);
        },
      },
      'heard:': {
        types: ['void', ['id']],
        implementation: () => {
          const data = input.availableData;
          // big numbers come as text here
          if (Number(data.length) === 0) $.exit(0);
          hears(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
          look();
          // oxlint-disable-next-line no-unused-expressions -- this calls it
          input.waitForDataInBackgroundAndNotify;
        },
      },
    },
  });
  // macOS tells of each button that goes down in other apps, and wants no permission for that as it does for keys. How long
  // ago the last one was it also says, but on macOS 27 up to half a second late.
  $.NSEvent.addGlobalMonitorForEventsMatchingMaskHandler(ANY_BUTTON_DOWN, (event) =>
    click($.CGEventGetLocation(event.CGEvent)),
  );
  const listener = $.TabctlFront.alloc.init;
  const heard = 'NSFileHandleDataAvailableNotification';
  $.NSNotificationCenter.defaultCenter.addObserverSelectorNameObject(listener, 'heard:', heard, input);
  // oxlint-disable-next-line no-unused-expressions -- this calls it
  input.waitForDataInBackgroundAndNotify;
  look();
  listener.performSelectorWithObjectAfterDelay('look:', null, EACH / 1000);
  console.log('ready');
  // oxlint-disable-next-line no-unused-expressions -- this calls it
  $.NSApplication.sharedApplication.run;
}
