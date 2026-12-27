// Things a page leaves lying around that nobody touches when a person uses it.
globalThis.watchTraps = (() => {
  const sprung = new Set();
  const here = /\/watch(er|ed)?[.?/]|\/watch\//;

  // The page's own copies of functions that a tool may use. Who calls one, other than this page?
  const wrap = (owner, name) => {
    const own = owner[name];
    if (typeof own !== 'function') return;
    owner[name] = function (...given) {
      const callers = String(new Error().stack).split('\n').slice(2);
      const by = callers[0] ?? 'nobody';
      if (!here.test(by)) sprung.add(`${name} was called${by.replace(/:\d+:\d+\)?$/, '')}`);
      return new.target ? Reflect.construct(own, given) : Reflect.apply(own, this, given);
    };
  };
  const bait = () => {
    for (const name of [
      'querySelector',
      'querySelectorAll',
      'elementFromPoint',
      'elementsFromPoint',
      'createTreeWalker',
    ])
      wrap(Document.prototype, name);
    for (const name of ['querySelectorAll', 'getBoundingClientRect', 'getClientRects', 'getAttribute', 'setAttribute'])
      wrap(Element.prototype, name);
    for (const name of [
      'matches',
      'closest',
      'checkVisibility',
      'scrollIntoView',
      'scrollIntoViewIfNeeded',
      'attachShadow',
    ])
      wrap(Element.prototype, name);
    for (const name of ['focus', 'click', 'blur']) wrap(HTMLElement.prototype, name);
    for (const name of ['dispatchEvent', 'addEventListener']) wrap(EventTarget.prototype, name);
    for (const name of ['getComputedStyle', 'getSelection', 'postMessage']) wrap(window, name);
    wrap(JSON, 'stringify');
    wrap(Array, 'from');
  };

  // Whoever listens to the console looks into what is written there.
  const consoleTrap = () => {
    const e = new Error('nothing');
    Object.defineProperty(e, 'stack', {
      configurable: true,
      get: () => sprung.add('console: the stack of an error') && '',
    });
    const mark = document.createElement('i');
    Object.defineProperty(mark, 'id', { get: () => sprung.add('console: the id of an element') && '' });
    const keys = new Proxy({}, { ownKeys: () => sprung.add('console: the keys of an object') && [] });
    const spoken = (x, what) => Object.assign(x, { toString: () => sprung.add(`console: ${what} as text`) && '' });
    const before = Error.prepareStackTrace;
    Error.prepareStackTrace = () => sprung.add('console: where an error happened') && '';
    for (const x of [e, mark, keys, Object.create(keys), spoken(/x/, 'a pattern'), spoken(new Date(), 'a date')])
      console.debug(x);
    console.debug(new Error('nothing'));
    Error.prepareStackTrace = before;
    // With a debugger that stops here this takes long, or for ever.
    const start = performance.now();
    // oxlint-disable-next-line no-debugger -- this is the trap
    debugger;
    if (performance.now() - start > 100) sprung.add('a debugger stopped the page');
  };

  // Workers that are held at their start, or that see something else than the page.
  const worker = async (kind) => {
    const start = performance.now();
    const w = kind === 'shared' ? new SharedWorker('/watch/worker.js') : new Worker('/watch/worker.js');
    const port = kind === 'shared' ? w.port : w;
    const answer = await Promise.race([
      new Promise((ok) => {
        port.onmessage = (m) => ok(m.data);
        port.postMessage('who are you?');
      }),
      new Promise((ok) => setTimeout(ok, 4000, ['no answer in 4 s'])),
    ]);
    if (kind !== 'shared') w.terminate();
    const slow = performance.now() - start > 1500 ? [`${kind} worker: slow to start`] : [];
    return [...slow, ...answer.map((x) => `${kind} worker: ${x}`)];
  };

  return { bait, consoleTrap, worker, sprung };
})();
