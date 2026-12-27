// Every function and property that can be reached from the page, one line each. Whatever changes one of them changes its line.
// Runs first in the page, so it keeps the browser's own functions before anyone can change them.
globalThis.watchFunctions = (() => {
  // oxlint-disable-next-line typescript/unbound-method -- kept on purpose, and always called with its function
  const text = Function.prototype.toString;
  const said = (f) => {
    try {
      return String(f());
    } catch (e) {
      return `${e.name}: ${e.message}`;
    }
  };
  // With a normal function this circle is refused. A Proxy lets it happen.
  const circle = (f) => {
    const before = Object.getPrototypeOf(f);
    try {
      Object.setPrototypeOf(f, Object.create(f));
      Object.setPrototypeOf(f, before);
      return 'can be its own ancestor';
    } catch (e) {
      return e.name;
    }
  };
  const describe = (f) => {
    const name = said(() => f.name);
    const facts = {
      source: said(() => Reflect.apply(text, f, [])),
      itself: said(() => f.toString()),
      length: said(() => f.length),
      keys: said(() => Reflect.ownKeys(f).map(String).join()),
      circle: circle(f),
    };
    const plain = `function ${name.replace(/^(get|set) /, '$1 ')}() { [native code] }`;
    if (facts.source === plain && facts.itself === plain) facts.source = facts.itself = undefined;
    if (/^length,name(,prototype)?$/.test(facts.keys)) facts.keys = undefined;
    if (facts.circle === 'TypeError') facts.circle = undefined;
    return `${name} ${JSON.stringify(facts)}`;
  };
  const isObject = (x) => (typeof x === 'object' && x !== null) || typeof x === 'function';

  return () => {
    const lines = [];
    const seen = new Set();
    const walk = (x, path, deep) => {
      if (!isObject(x) || seen.has(x)) return;
      seen.add(x);
      // What is in the document is watched by an observer.
      if (deep > 6 || (x instanceof Node && x !== document)) return;
      const keys = Reflect.ownKeys(x);
      if (typeof x !== 'function') lines.push(`${path} has ${keys.map(String).join()}`);
      for (const key of keys) {
        const at = `${path}.${String(key)}`;
        const d = Object.getOwnPropertyDescriptor(x, key);
        if (!d) continue;
        const flags = `${d.writable ? 'w' : '-'}${d.enumerable ? 'e' : '-'}${d.configurable ? 'c' : '-'}`;
        for (const part of ['value', 'get', 'set']) {
          const f = d[part];
          if (typeof f === 'function') lines.push(`${at} ${part} ${flags} ${describe(f)}`);
          else if (part in d && f !== undefined && !isObject(f) && x !== window)
            lines.push(`${at} ${flags} ${typeof f}`);
          walk(f, at, deep + 1);
        }
      }
      walk(Object.getPrototypeOf(x), `${path}.__proto__`, deep + 1);
    };
    walk(window, 'window', 0);
    // Objects that only a getter gives.
    for (const name of [
      'navigator',
      'document',
      'screen',
      'history',
      'location',
      'performance',
      'crypto',
      'navigation',
    ])
      walk(window[name], name, 0);
    for (const name of [
      'credentials',
      'geolocation',
      'clipboard',
      'mediaDevices',
      'permissions',
      'serviceWorker',
      'storage',
    ])
      walk(navigator[name], `navigator.${name}`, 0);
    return lines;
  };
})();
