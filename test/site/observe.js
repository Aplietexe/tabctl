// Writes down everything a page can observe about who uses it: each event with all that it says, and what else gives a
// tool away. The same file runs in the page and in its frame of another site.
const about = new URLSearchParams(location.search);
const name = about.get('page');
const started = performance.now();
let waiting = [];
const flush = () => {
  if (waiting.length === 0) return;
  void fetch('/said', { method: 'POST', body: JSON.stringify({ page: name, what: 'seen', more: waiting }) });
  waiting = [];
};
let count = 0;
const note = (entry) => {
  // what is sent first does not always arrive first
  if (waiting.push({ n: count++, ...entry }) === 1) setTimeout(flush, 100);
};
const place = (node) =>
  node === window ? 'window' : node === document ? 'document' : (node?.id ?? '') || node?.nodeName;

const EVENTS =
  'pointerover pointerdown pointermove pointerup pointercancel gotpointercapture mouseover mousedown mousemove mouseup click dblclick ' +
  'auxclick contextmenu wheel scroll scrollend keydown keypress keyup beforeinput input change compositionstart compositionend ' +
  'paste copy cut focusin focusout focus blur visibilitychange pagehide freeze resume resize selectstart cancel ' +
  'dragstart dragenter dragover drop dragend touchstart fullscreenchange beforeprint';
// What an event says, apart from where it was: that is given as relations, which are the same in every window.
const FIELDS =
  'isTrusted button buttons detail pressure pointerType pointerId width height tiltX tiltY twist altitudeAngle ' +
  'azimuthAngle tangentialPressure isPrimary persistentDeviceId deltaX deltaY deltaMode key code keyCode which charCode ' +
  'location repeat isComposing shiftKey ctrlKey altKey metaKey inputType data composed cancelable movementX movementY';
for (const type of EVENTS.split(' '))
  window.addEventListener(
    type,
    (event) => {
      const seen = { at: Math.round(performance.now() - started), type, on: place(event.target) };
      for (const field of FIELDS.split(' ')) if (event[field] !== undefined) seen[field] = event[field];
      if ('screenX' in event) {
        seen.x = event.clientX;
        seen.y = event.clientY;
        seen.fromScreen = [event.screenX - event.clientX, event.screenY - event.clientY];
      }
      if (event.getCoalescedEvents) seen.coalesced = event.getCoalescedEvents().length;
      if (event.getModifierState)
        seen.locks = ['CapsLock', 'NumLock'].filter((lock) => event.getModifierState(lock)).join();
      if (event.sourceCapabilities) seen.touch = event.sourceCapabilities.firesTouchEvents;
      else if ('sourceCapabilities' in event) seen.touch = null;
      seen.lag = Math.round(performance.now() - event.timeStamp);
      seen.active = navigator.userActivation.isActive;
      seen.ever = navigator.userActivation.hasBeenActive;
      seen.focus = document.hasFocus();
      seen.visible = document.visibilityState;
      if (type === 'scrollend') seen.top = Math.round(scrollY);
      if (type === 'resize') seen.sizes = [innerWidth, innerHeight, outerWidth, outerHeight];
      note(seen);
    },
    { capture: true, passive: true },
  );

// Anything put into the page, also for a moment.
new MutationObserver((changes) => {
  for (const { type, target, attributeName, addedNodes, removedNodes } of changes) {
    const nodes = [...addedNodes, ...removedNodes].map((node) => node.nodeName);
    note({ type: 'mutation', kind: type, on: place(target), attribute: attributeName, nodes });
  }
}).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

const names = () => Object.getOwnPropertyNames(window).sort();
const before = names();

/** What does not depend on an event. */
async function look() {
  const drawn = () =>
    new Promise((done) => {
      let count = 0;
      const from = performance.now();
      const next = () => (count++, performance.now() - from > 1_000 ? done(count) : requestAnimationFrame(next));
      requestAnimationFrame(next);
      setTimeout(() => done(count), 1_500);
    });
  // The best of three: while the computer has no time for a page in front, it looks like one behind.
  let frames = 0;
  for (let i = 0; i < 3 && frames <= 20; i++) frames = Math.max(frames, await drawn());
  // A browser that hands on what is written to the console asks for the stack of each error in it.
  let looked = 0;
  const { prepareStackTrace } = Error;
  Error.prepareStackTrace = () => (looked += 1);
  console.log(new Error('nothing'));
  Error.prepareStackTrace = prepareStackTrace;
  const worker = await new Promise((done) => {
    const from = performance.now();
    const own = new Worker(URL.createObjectURL(new Blob(['postMessage(navigator.webdriver ?? null)'])));
    own.onmessage = () => done(performance.now() - from < 2_000 ? 'started' : 'late');
    setTimeout(() => done('never'), 3_000);
  });
  const native = (what) => /^function [\w ]*\(\) \{ \[native code\] \}$/.test(Function.prototype.toString.call(what));
  const changed = [
    'requestAnimationFrame',
    'fetch',
    'open',
    'print',
    'alert',
    'confirm',
    'prompt',
    'setTimeout',
  ].filter((key) => !native(window[key]) || !native(window[key].toString));
  return {
    webdriver: navigator.webdriver,
    looked,
    worker,
    changed,
    // some are made only when they are first used
    added: names().filter((key) => !before.includes(key)),
    draws: frames > 20 ? 'as in front' : frames,
    visible: document.visibilityState,
    focus: document.hasFocus(),
    window:
      innerWidth <= outerWidth && innerHeight < outerHeight && outerWidth <= screen.width ? 'can be' : 'cannot be',
    sizes: [innerWidth, innerHeight, outerWidth, outerHeight, screenX, screenY, screen.width, screen.height],
    marks: document.documentElement.getAttributeNames().join(),
    active: navigator.userActivation.isActive,
    ever: navigator.userActivation.hasBeenActive,
  };
}
// The test asks through the address of the page itself.
window.addEventListener('hashchange', () => {
  // Only to say that everything before it has been told.
  if (location.hash === '#mark') note({ type: 'mark' });
  if (location.hash === '#look') void look().then((seen) => note({ type: 'look', ...seen }));
});
note({ type: 'ready' });
