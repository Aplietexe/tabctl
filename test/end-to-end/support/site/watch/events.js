// Everything that happens to the page: each event with all it says, and each change of the document.
globalThis.watchEvents = (() => {
  const events = [];
  const changes = [];
  const name = (x) => {
    if (x === window) return 'window';
    if (x === document) return 'document';
    if (!(x instanceof Node)) return x === null ? 'nothing' : typeof x;
    if (x.nodeType !== 1) return `${x.nodeName} ${JSON.stringify(x.nodeValue?.trim().slice(0, 40) ?? '')}`;
    const more = [...x.attributes].filter((a) => a.name !== 'src').map((a) => ` ${a.name}=${JSON.stringify(a.value)}`);
    return x.id ? `${x.localName}#${x.id}` : `<${x.localName}${more.join('')}>`;
  };

  const MODIFIERS = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'NumLock', 'AltGraph'];
  // Read without the values that differ between any two clicks. Those are judged by how they fit together, below.
  const PLACE = /^(timeStamp|(client|screen|page|layer|offset|movement|webkitMovement)[XY]|x|y)$/;
  const facts = (e) => {
    const found = {};
    for (let p = Object.getPrototypeOf(e); p && p !== Object.prototype; p = Object.getPrototypeOf(p))
      for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(p))) {
        if (!d.get || PLACE.test(key) || key in found) continue;
        const v = Reflect.apply(d.get, e, []);
        if (key === 'sourceCapabilities') found[key] = v ? `fires touch events: ${v.firesTouchEvents}` : 'none';
        else if (typeof v !== 'object' && typeof v !== 'function') found[key] = v;
        else if (v instanceof Node || v === window || v === null) found[key] = name(v);
      }
    found.isTrusted = e.isTrusted;
    if (e.getModifierState) found.held = MODIFIERS.filter((m) => e.getModifierState(m)).join();
    if (e.getCoalescedEvents) found.coalesced = Math.min(1, e.getCoalescedEvents().length);
    found.active = `${navigator.userActivation.isActive}, ever ${navigator.userActivation.hasBeenActive}`;
    found.focused = document.hasFocus();
    found.visible = document.visibilityState;
    found.stack = String(new Error().stack)
      .split('\n')
      .slice(2)
      .map((l) => l.trim());
    if (e instanceof MouseEvent) Object.assign(found, place(e));
    return found;
  };
  let last;
  const place = (e) => {
    const whole = [e.clientX, e.clientY, e.screenX, e.screenY].every(Number.isInteger);
    const at = document.elementFromPoint(e.clientX, e.clientY);
    const found = {
      'whole numbers': whole,
      'is where the element is': e.target instanceof Node && (e.target.contains(at) || /out|leave/.test(e.type)),
      // Where the page begins on the screen. The test compares it with the window's own place.
      begins: [e.screenX - e.clientX, e.screenY - e.clientY],
    };
    if (e.type === 'mousemove') {
      if (last)
        found['movement fits'] =
          Math.abs(e.screenX - last[0] - e.movementX) + Math.abs(e.screenY - last[1] - e.movementY) < 2;
      last = [e.screenX, e.screenY];
    }
    return found;
  };

  const types = new Set(['pointerrawupdate', 'textInput', 'compositionstart', 'compositionupdate', 'compositionend']);
  for (const type of ['focusin', 'focusout', 'DOMActivate', 'visibilitychange', 'touchstart', 'touchend', 'touchmove'])
    types.add(type);
  for (const o of [window, Document.prototype, HTMLElement.prototype, Element.prototype])
    for (const key of Object.keys(o)) if (key.startsWith('on')) types.add(key.slice(2));
  for (const type of ['beforeunload', 'unload', 'pagehide']) types.delete(type);
  // Names the tool under judgement uses for messages of its own. A page can learn them from its published code.
  for (const type of globalThis.NAMES) types.add(type);
  const note = (e) => events.push({ type: e.type, on: name(e.target), facts: facts(e) });
  for (const type of types) addEventListener(type, note, { capture: true, passive: true });

  const describe = (r) => {
    const on = name(r.target);
    if (r.type === 'attributes')
      return [`${on}: ${r.attributeName} was ${r.oldValue}, is ${r.target.getAttribute(r.attributeName)}`];
    if (r.type === 'characterData') return [`${on}: text changed`];
    return [
      ...[...r.removedNodes].map((n) => `${on}: - ${name(n)}`),
      ...[...r.addedNodes].map((n) => `${on}: + ${name(n)}`),
    ];
  };
  const take = (l) => changes.push(...l.flatMap(describe));
  const observer = new MutationObserver(take);
  const everything = { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true };
  observer.observe(document, everything);

  return { events, changes, name, flush: () => take(observer.takeRecords()) };
})();
